import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { join } from "node:path"
import { makeProjects } from "../../core/accounts/fixtures/projects.ts"
import { finishCutUses, keepMonth } from "../../core/accounts/index.ts"
import type { Key } from "../../core/accounts/index.ts"
import { setMonthly } from "../../core/accounts/fixtures/limit.ts"
import { raiseLimit } from "../../core/accounts/raise-limit.ts"
import type { Caller } from "../../core/program/caller.ts"
import { Place } from "../../core/program/place.ts"
import { layerRecords } from "../../core/records/index.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import { AccountId } from "../../core/schema/ids.ts"
import { Files } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import layerCallLog from "../../core/state/call-log.ts"
import { layerStore } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { act, chat, controller, generalCto, read, refusal } from "../owner-side/fixtures/desk.ts"
import limit from "./limit.ts"

const owner: Caller = { _tag: "Owner", inputIsTerminal: true }
const key = { id: AccountId.make("key-1"), provider: "keys", monthly_usd: 20 } as unknown as Key

/** A project with its real git, records and store, on a computer with a key. */
const inProject = <A, E, R>(body: (mstackHome: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const { layer, mstackHome } = yield* makeProjects()
    return yield* Effect.provide(body(mstackHome), layerCallLog.pipe(Layer.provideMerge(Layer.merge(layerRecords, layerStore)), Layer.provideMerge(layer)))
  }).pipe(Effect.scoped, Effect.provide(layerSystem))

const limitIn = (mstackHome: string) =>
  Effect.gen(function*() {
    const file = (yield* Effect.fromResult(parseYaml(yield* (yield* Files).read(join(mstackHome, "accounts.yaml"))))) as { accounts: ReadonlyArray<Key> }
    return file.accounts.find(({ id }) => id === "key-1")?.monthly_usd
  })
const logged = Effect.map(Effect.flatMap(Records, (records) => records.decisionLog), (rows) =>
  rows.filter(({ subject }) => subject === "account/key-1").map(({ actor, decision, why }) => [actor, decision, why]))

describe("account limit", () => {
  it.live("the owner changes the amount at any time, it opens the key at once, and the records say who did it", () =>
    inProject((home) =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 21 })
        expect((yield* read(limit, "only", { account: "key-1", usd: "60" }, { caller: owner })).trimEnd()).toBe("key-1: USD 20 -> 60 a month")
        expect(yield* limitIn(home)).toBe(60)
        expect(yield* (yield* MachineStore).row("account_state", { account: key.id })).toMatchObject({ state: "unknown" })
        expect((yield* read(limit, "only", { account: "key-1", usd: "60" }, { caller: owner })).trimEnd()).toBe("key-1: it was USD 60 a month already")
        yield* act(limit, "only", { account: "key-1", usd: "30", words: "bájalo a 30" }, { caller: controller })
        expect(yield* logged).toEqual([
          ["owner", "USD 60 a month", "The owner changed it at their terminal"],
          ["owner", "USD 30 a month", "bájalo a 30"]
        ])
      })), 60_000)

  it.live("a call that is repeated with its id says the same, and writes nothing more", () =>
    inProject((home) =>
      Effect.gen(function*() {
        const again = { caller: owner, id: "0b5f3c52-6f6d-4f0e-9a39-6d737461636b" as never }
        const first = yield* act(limit, "only", { account: "key-1", usd: "60" }, again)
        yield* act(limit, "only", { account: "key-1", usd: "90" }, { caller: owner })
        expect(yield* act(limit, "only", { account: "key-1", usd: "60" }, again)).toEqual(first)
        expect(yield* limitIn(home)).toBe(90)
        expect(yield* logged).toHaveLength(2)
      })), 60_000)

  it.effect.each(["", " ", "0x10", "1e3", "-5", "12,50", "NaN", "Infinity", "40 USD"])("%j is not an amount, and one such as 12.50 is", (usd) =>
    Effect.gen(function*() {
      const read = Schema.decodeUnknownEffect(limit.Input.only)
      const no = yield* Effect.flip(read({ account: "key-1", usd }))
      expect(no.message).toContain("an amount, such as 40 or 12.50")
      for (const [text, amount] of [["0", 0], ["40", 40], ["12.50", 12.5]] as const) {
        expect(yield* read({ account: "key-1", usd: text })).toMatchObject({ usd: amount })
      }
    }))

  it.live("is refused to who is not the owner, and for what is not a key", () =>
    inProject((home) =>
      Effect.gen(function*() {
        const given = { account: "key-1", usd: "60" }
        expect(yield* refusal(limit, "only", given, { caller: controller })).toBe("not-the-owner")
        expect(yield* refusal(limit, "only", { account: "plan-1", usd: "60" }, { caller: owner })).toBe("not-a-key")
        expect(yield* refusal(limit, "only", { account: "key-9", usd: "60" }, { caller: owner })).toBe("not-a-key")
        yield* Effect.forEach([generalCto, chat], (caller) => Effect.flip(act(limit, "only", { ...given, words: "sí" }, { caller })))
        expect(yield* limitIn(home)).toBe(20)
        expect(yield* logged).toEqual([])
      })), 60_000)
})

describe("account limit, killed at any point", () => {
  /** It dies at the write number `at`, of the intent, the file, the record and the end of the intent: before it, or right after it. */
  const dying = Effect.fnUntraced(function*<A, E, R>(at: number, isAfter: boolean, work: Effect.Effect<A, E, R>) {
    let count = 0
    const step = <B, F, S>(one: Effect.Effect<B, F, S>): Effect.Effect<B, F, S> =>
      Effect.suspend(() => {
        count += 1
        if (count !== at) return one
        return isAfter ? Effect.andThen(one, Effect.die("killed")) : Effect.die("killed")
      })
    const [files, records, store] = [yield* Files, yield* Records, yield* Store]
    const exit = yield* Effect.exit(work.pipe(
      Effect.provideService(Files, { ...files, write: (path, ...rest) => path.endsWith("accounts.yaml") ? step(files.write(path, ...rest)) : files.write(path, ...rest) }),
      Effect.provideService(Records, { ...records, write: (what) => step(records.write(what)) }),
      Effect.provideService(Store, { ...store, transaction: (body) => step(store.transaction(body)) })
    ))
    expect(exit._tag).toBe("Failure")
  })
  const finish = Effect.flatMap(Effect.flatMap(Place, ({ project }) => project), finishCutUses)
  const open = Effect.flatMap(Store, (store) => store.rows("intent", { done_at: null }))

  it.live.each([1, 2, 3, 4].flatMap((at) => [[at, false], [at, true]] as const))("at the write %i (after it: %s), the supervisor finishes it, once", ([at, isAfter]) =>
    inProject((home) =>
      Effect.gen(function*() {
        yield* dying(at, isAfter, act(limit, "only", { account: "key-1", usd: "60", words: "súbelo a 60" }, { caller: controller }))
        yield* finish
        yield* finish
        // Nothing was written before the intent
        const isDone = at > 1 || isAfter
        expect(yield* limitIn(home)).toBe(isDone ? 60 : 20)
        expect(yield* logged).toEqual(isDone ? [["owner", "USD 60 a month", "súbelo a 60"]] : [])
        expect(yield* open).toEqual([])
      })), 60_000)

  it.live("another order goes after the one that was cut, and an amount that is newer than it stays", () =>
    inProject((home) =>
      Effect.gen(function*() {
        const order = (usd: string) => act(limit, "only", { account: "key-1", usd }, { caller: owner })
        yield* dying(1, true, order("60"))
        yield* order("30")
        expect((yield* logged).map(([, decision]) => decision)).toEqual(["USD 60 a month", "USD 30 a month"])
        yield* dying(1, true, order("80"))
        yield* setMonthly(key.id, 45)
        yield* finish
        expect(yield* limitIn(home)).toBe(45)
        expect(yield* open).toEqual([])
      })), 60_000)

  it.live("an amount that was in force has its row, whoever changes it before it was written", () =>
    inProject((home) =>
      Effect.gen(function*() {
        const order = (usd: string) => act(limit, "only", { account: "key-1", usd }, { caller: owner })
        const decisions = Effect.map(logged, (rows) => rows.map(([, decision]) => decision))
        // The file has 50, and nothing says it. Then the owner answers a question with 60
        yield* dying(2, true, order("50"))
        expect([yield* limitIn(home), yield* decisions]).toEqual([50, []])
        yield* raiseLimit({ account: key.id, before: 50, monthly_usd: 60 })
        expect([yield* limitIn(home), yield* decisions, yield* open]).toEqual([60, ["USD 50 a month"], []])
        // And here somebody writes in the file by hand
        yield* dying(2, true, order("70"))
        yield* setMonthly(key.id, 45)
        yield* finish
        yield* finish
        expect([yield* limitIn(home), yield* open]).toEqual([45, []])
        expect(yield* decisions).toEqual(["USD 50 a month", "USD 70 a month, and it changed again before this was written"])
      })), 60_000)

  it.live("what the owner chose in a question opens the key at once, and changes only the limit that they saw", () =>
    inProject((home) =>
      Effect.gen(function*() {
        yield* keepMonth(key, { usd: 25 })
        yield* raiseLimit({ account: key.id, before: 20, monthly_usd: 60 })
        expect(yield* limitIn(home)).toBe(60)
        expect(yield* (yield* MachineStore).row("account_state", { account: key.id })).toMatchObject({ state: "unknown" })
        expect(yield* (yield* MachineStore).row("account_window", { account: key.id, window: "month" })).toMatchObject({ amount: 25 })
        yield* raiseLimit({ account: key.id, before: 20, monthly_usd: 80 })
        expect(yield* limitIn(home)).toBe(60)
        expect(yield* Effect.flip(raiseLimit({ account: AccountId.make("plan-1"), before: 20, monthly_usd: 60 }))).toMatchObject({ rule: "not-a-key" })
      })), 60_000)
})
