import type { Context as Cordis } from "@deepseek-ai/cordis"
import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { setClock } from "../../../test/support/clock.ts"
import { makeModelServer, quotaEnded, say, serverFailed } from "../../../test/support/model-server/index.ts"
import type { Step } from "../../../test/support/model-server/index.ts"
import { byHours, byShare, change, layerTeam, opens, session, teamFiles, thatIsRead, week, works } from "../../core/accounts/fixtures/team.ts"
import { Home } from "../../core/accounts/fixtures/computer.ts"
import { accounts as someAccounts } from "../../core/records/fixtures/machine.ts"
import { layerAccounts } from "../../core/accounts/index.ts"
import { newState } from "../../core/accounts/state.ts"
import { Address } from "../../core/schema/address.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { dutyId } from "../../core/schema/duties.ts"
import type { DutyKind } from "../../core/schema/duties.ts"
import { sha256 } from "../../core/schema/hash.ts"
import { AccountId, Time } from "../../core/schema/ids.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { Duties } from "../../core/services/duties.ts"
import { Goals, Sessions } from "../../core/services/host.ts"
import { Files } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { redirectFetch } from "../accounts/fixtures/redirect.ts"
import { layerCredentials } from "../accounts/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { AtWork, layerAtWork } from "./at-work.ts"
import { askAgain, dropHeldGoals, takeChosen, tellNotRead, usedNow } from "./fibers/quota.ts"

const plan = AccountId.make("plan-1")
const key = AccountId.make("key-1")

// With a price for a model that the library has: with a limit, no other one is asked
const providers = thatIsRead.map((one) => one.id === "keys" ? { ...one, reached_by: { adapter: "pi-ai" as const, provider: "openai" }, spent: { codes: ["insufficient_quota"] as const, back_at: "unknown" as const, ask_again_minutes: 60 }, prices: { ...one.prices, "gpt-6.2-sol": { input: 2, output: 10 } } } : one)

/** The part of dsh that these need: what is open, what is in a turn, and its goals. */
const team = (limit: object | null = null) => {
  const busy = new Set<string>()
  const asked: Array<readonly [string, string]> = []
  const cleared: Array<string> = []
  const said: Array<string> = []
  const layer = Layer.mergeAll(
    layerAtWork,
    Layer.mock(Stages)({ of: () => Effect.succeed({ facts: {} } as never) }),
    Layer.mock(Goals)({ clear: (one) => Effect.sync(() => void cleared.push(one)) }),
    Layer.mock(Sessions)({
      look: (id) => Effect.sync(() => ({ session: id, idle: !busy.has(id), tokens: 0, last_event_at: Time.make("2026-12-23T12:00:00.000Z"), tool_running: false })),
      useAccount: (id, account) => Effect.sync(() => void asked.push([id, account]))
    }),
    Layer.succeed(Dsh, { logger: { error: (text: string) => said.push(text), warn: (text: string) => said.push(text) } } as unknown as Cordis),
    layerAccounts
  ).pipe(Layer.provideMerge(layerCredentials), Layer.provideMerge(layerTeam(teamFiles(limit), { providers })))
  return { busy, asked, cleared, said, layer }
}

const waits = (kind: DutyKind, address: string, subject: string, waits_for: "account" | "limit") =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.put("duty_state", {
        duty: dutyId({ kind, address: Address.make(address), subject } as never),
        revision: sha256("one"),
        attempt: 0,
        given: 0,
        waits_for,
        passed_to: null,
        since: tx.at,
        waits_since: tx.at
      })))

const stateOf = (account: AccountId) => Effect.flatMap(MachineStore, (machine) => machine.row("account_state", { account }))
const accountsNow = Effect.flatMap(Store, (store) => Effect.map(store.rows("session"), (rows) => Object.fromEntries(rows.map(({ account, address, effort, model }) => [address, [account, model, effort]]))))

describe("the account that the owner chose", () => {
  const second = Effect.gen(function*() {
    const { mstackHome } = yield* Home
    yield* (yield* Files).write(join(mstackHome, "accounts.yaml"), printYaml({ ...someAccounts, pools: { ...someAccounts.pools, main: { account: "plan-2", projects: "all" } } }))
  })

  it.effect("goes to the sessions at rest at once, and to one in a turn when it ends, with no round before", () => {
    const { asked, busy, cleared, layer } = team()
    return Effect.gen(function*() {
      yield* setClock()
      const { goals } = yield* AtWork
      const [one, two, reader] = [session("writer/one"), session("writer/two", { state: "busy" }), session("reviewer/one", { account: key })]
      yield* opens(change("one", "WEB-001"), change("two", "WEB-002"))
      yield* works(one, two, reader)
      busy.add(two.id)
      goals.set(two.id, [])
      assert.isFalse(yield* takeChosen)
      assert.deepStrictEqual(asked, [])

      yield* second
      assert.isTrue(yield* takeChosen)
      assert.deepStrictEqual(asked, [[one.id, "plan-2"]])
      assert.deepStrictEqual(cleared, [two.id])
      assert.deepStrictEqual(yield* accountsNow, {
        "writer/one": ["plan-2", "model-a", "high"],
        "writer/two": ["plan-1", "model-a", "high"],
        "reviewer/one": ["key-1", "model-a", "high"]
      })

      busy.clear()
      const store = yield* Store
      yield* store.transaction((tx) => tx.update("session", { id: two.id }, { state: "idle" }))
      assert.isFalse(yield* takeChosen)
      assert.deepStrictEqual((yield* accountsNow)["writer/two"], ["plan-2", "model-a", "high"])
    }).pipe(Effect.provide(layer))
  })

  it("is never chosen here: no file of the supervisor has what changes it", () => {
    const folder = import.meta.dirname
    const files = readdirSync(folder, { recursive: true, encoding: "utf8" }).filter((name) => name.endsWith(".ts") && !name.endsWith(".test.ts"))
    assert.isAbove(files.length, 20)
    for (const name of files) assert.notMatch(readFileSync(join(folder, name), "utf8"), /accounts\/(use|set-limit)\.ts|useAccount\(\{|changeAccounts/, name)
  })
})

describe("a spent account whose provider said no hour", () => {
  const spend = (next: string) =>
    Effect.flatMap(MachineStore, (machine) => machine.transaction((tx) => tx.put("account_state", { ...newState(key), state: "spent", next_try_at: Time.make(next) })))

  const answered = Effect.fnUntraced(function*(step: Step, next = "2026-12-23T12:00:00.000Z") {
    yield* setClock()
    const server = yield* makeModelServer({ sessions: [{ name: "try", match: () => true, turns: () => step }] })
    yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
    const accounts = yield* Accounts
    const account = (yield* accounts.file).accounts.find(({ id }) => id === key)!
    yield* (yield* Credentials).keep(account, { secret: Redacted.make("a-made-up-key"), renew_at: null })
    yield* opens(change("one", "WEB-001"))
    yield* spend(next)
    yield* waits("review", "reviewer/one", "one", "account")
    yield* askAgain(new Map())
    return server.requests
  })

  it.effect("is asked with one short request, and opens for everybody when it answers", () =>
    Effect.gen(function*() {
      const requests = yield* answered(say("ready"))
      assert.lengthOf(requests, 1)
      assert.deepInclude(yield* stateOf(key), { state: "open", next_try_at: null })
      assert.lengthOf(yield* (yield* Store).rows("event", { kind: "account.open" }), 1)
    }).pipe(Effect.scoped, Effect.provide(team().layer)))

  it.effect("is not asked before its time", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* answered(say("ready"), "2026-12-23T12:00:01.000Z"), [])
      assert.strictEqual((yield* stateOf(key))?.state, "spent")
    }).pipe(Effect.scoped, Effect.provide(team().layer)))

  it.effect("waits as long again when it still has none", () =>
    Effect.gen(function*() {
      assert.lengthOf(yield* answered(quotaEnded()), 1)
      assert.deepInclude(yield* stateOf(key), { state: "spent", next_try_at: Time.make("2026-12-23T13:00:00.000Z") })
    }).pipe(Effect.scoped, Effect.provide(team().layer)))

  it.effect("is left to the first role that waits, when the answer says nothing of its quota", () =>
    Effect.gen(function*() {
      yield* answered(serverFailed())
      assert.deepInclude(yield* stateOf(key), { state: "spent", next_try_at: Time.make("2026-12-23T12:00:00.000Z") })
    }).pipe(Effect.scoped, Effect.provide(team().layer)))
})

describe("the limit of a request", () => {
  it.effect("takes away the goals of what it holds, and of nothing else", () => {
    const { cleared, layer } = team(byHours)
    return Effect.gen(function*() {
      yield* setClock("2026-12-23T23:00:00.000Z")
      const { goals } = yield* AtWork
      yield* opens(change("one", "WEB-001"), change("two", "WEB-002"))
      const [one, two] = [session("writer/one"), session("writer/two")]
      const of = (name: string) => [{ id: dutyId({ kind: "write", address: Address.make(`writer/${name}`), subject: name } as never), revision: sha256("one") }]
      goals.set(one.id, of("one"))
      goals.set(two.id, of("two"))
      yield* dropHeldGoals
      assert.deepStrictEqual(cleared, [one.id])
      assert.deepStrictEqual([...goals.keys()], [two.id])
    }).pipe(Effect.provide(layer))
  })

  it.effect("reads the plan also when all that waits for it is an item that nobody may open yet, and says that it cannot be read", () => {
    const nothingOwed = Layer.mock(Duties)({ now: Effect.succeed([]) })
    return Effect.gen(function*() {
      yield* setClock()
      yield* week(60)
      assert.deepStrictEqual([...yield* usedNow], [plan])
      yield* tellNotRead
      const notices = Effect.flatMap(Records, (records) => records.list("notice"))
      assert.deepStrictEqual(yield* notices, [])
      yield* week(60, { read_at: Time.make("2026-12-23T10:00:00.000Z"), error: "the Codex of the owner: it did not answer in 30 seconds" })
      yield* tellNotRead
      assert.lengthOf(yield* notices, 1)
      yield* week(1)
      assert.deepStrictEqual([...yield* usedNow], [])
    }).pipe(Effect.provide(nothingOwed), Effect.provide(team(byShare).layer))
  })

  it.effect("tells the owner once that the use of the plan cannot be read, and what waits for it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* opens(change("one", "WEB-001"))
      yield* week(20, { read_at: Time.make("2026-12-23T10:00:00.000Z"), error: "the Codex of the owner: it did not answer in 30 seconds" })
      const notices = Effect.flatMap(Records, (records) => records.list("notice"))
      yield* tellNotRead
      assert.deepStrictEqual(yield* notices, [])
      yield* waits("write", "writer/one", "one", "limit")
      yield* tellNotRead
      yield* tellNotRead
      const [one, ...more] = yield* notices
      assert.deepStrictEqual(more, [])
      assert.strictEqual(one!.id, "2026-12-23-limit-fechas-110000")
      assert.include(one!.value.before, "plan-1")
      assert.include(one!.value.before, "el programa que lo lee no respondió")
      assert.notInclude(one!.value.before, "did not answer")
      assert.lengthOf(yield* (yield* Store).rows("outbox", { kind: "notice" }), 1)
    }).pipe(Effect.provide(team(byShare).layer)))
})
