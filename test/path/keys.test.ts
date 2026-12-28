import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { monthRow } from "../../src/core/accounts/index.ts"
import { accountReport } from "../../src/core/accounts/report.ts"
import { answerDecision } from "../../src/core/owner/decisions.ts"
import { decisionHash, itemOf } from "../../src/core/owner/marks.ts"
import type { Call } from "../../src/core/program/contract.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { parseYaml, printYaml } from "../../src/core/schema/codec.ts"
import { AccountId } from "../../src/core/schema/ids.ts"
import type { Accounts, Provider } from "../../src/core/schema/machine/index.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Records } from "../../src/core/services/records.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer } from "../support/model-server/index.ts"
import type { Turn } from "../support/model-server/index.ts"
import { defaultProject, makeWorld, outsideTemporary } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { keepKey, keys, provider, signIn } from "./accounts.ts"
import { confirm, ctosOf, first, recordsOf, second, waitUntilMerged, workersOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

// "Done when" of B4, with a real dsh, the whole product and a server that is a script.

const writer = `writer/${first.change}`
const main = AccountId.make("main")
const priced = { ...provider, prices: { "model-a": { input: 1, output: 2 }, "model-b": { input: 1, output: 2 } } }

/** The files of the accounts, with the limits and the providers of the test. */
const signedIn = Effect.fnUntraced(function*(world: World, providers: ReadonlyArray<typeof provider>, change: (all: typeof Accounts.Encoded) => typeof Accounts.Encoded) {
  const files = yield* Files
  yield* signIn(world)
  const path = join(world.mstackHome, "accounts.yaml")
  const all = (yield* Effect.orDie(Effect.fromResult(parseYaml(yield* files.read(path))))) as typeof Accounts.Encoded
  yield* files.write(path, printYaml(change(all)))
  yield* files.write(join(world.mstackHome, "providers.yaml"), printYaml({ format: "2.0", providers }))
  return providers as unknown as ReadonlyArray<Provider>
})
const sum = (all: ReadonlyArray<number>) => all.reduce((one, other) => one + other, 0)
const withLimit = (monthly_usd: number) => (all: typeof Accounts.Encoded) => ({ ...all, accounts: all.accounts.map((one) => ({ ...one, monthly_usd })) })

it.live("at its limit the key makes no more requests, the owner is asked, and with the yes the work goes on by itself", () =>
  Effect.gen(function*() {
    const roles = {
      ...defaultProject.roles,
      "general-cto": { ...defaultProject.roles["general-cto"]!, pool: "second" },
      "line-cto": { ...defaultProject.roles["line-cto"]!, pool: "second" }
    }
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first), project: { roles } })
    const [writes, reviews] = workersOf(first, join(world.project, "outside.txt"))
    const [[one, ...more]] = writes!.turns as readonly [Turn]
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first]),
        // Five million tokens, in the middle of its turn
        { ...writes!, turns: [[{ ...one!, usage: { input: 3000, cached: 500, written: 2000, output: 5_000_000 } } as Turn[number]], more] },
        reviews!
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const machine = yield* MachineStore
      const records = yield* Records
      const dsh = yield* startDsh(world, model.url, undefined, { providers: signedIn(world, [priced], withLimit(5)) })
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(store.waitFor(store.row("duty_state", { waits_for: "account" })))
      const asked = yield* dsh.unlessItEnds(store.waitFor(Effect.map(records.list("decision"), (all) => all[0])))
      expect(model.requestsOf(writer)).toHaveLength(1)
      expect((yield* machine.row("account_window", monthRow(main)))?.amount).toBeCloseTo(10.003, 6)
      expect(yield* machine.row("account_state", { account: main })).toMatchObject({ state: "spent", resets_at: expect.stringMatching(/T/) })
      expect(asked.value.header).toMatchObject({ kind: "money", asked_by: "supervisor", options: [{}, { sets: { account: "main", monthly_usd: 15 } }, {}] })
      expect(yield* store.rows("outbox", { kind: "notice" })).toEqual([])

      yield* store.transaction((tx) => tx.put("shown", { item: itemOf("decision", asked.id), text_hash: decisionHash(asked.value), at: tx.at }))
      const owner: Call = { caller: { _tag: "Controller", tool: "claude", chat: "a" }, requestId: "0b5f3c52-6f6d-4f0e-9a39-6d737461636b" as never }
      yield* answerDecision({ decision: asked.id as never, option: "B", words: "sí" }, owner, Effect.void)

      yield* dsh.unlessItEnds(waitUntilMerged(first))
      expect(new Set(model.requestsOf(writer).map(({ credential, model }) => `${credential} ${model}`))).toEqual(new Set([`${keys.main} model-a`]))
      const kinds = (yield* store.rows("event", { subject: "main" }, { order: ["seq"] })).map(({ kind }) => kind)
      expect(kinds).toEqual(["account.spent", "account.open"])
      expect(yield* records.list("decision")).toHaveLength(1)
      // With what was written in the cache, and with the turn that the limit cut
      const months = yield* machine.rows("account_window", { window: "month" })
      const inReport = (yield* accountReport({ by: "model", waits: false })).map(({ usd }) => usd ?? NaN)
      expect(Math.abs(sum(inReport) - sum(months.map(({ amount }) => amount ?? NaN)))).toBeLessThan(0.0002)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerRecords), Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a role changes from one provider to another by editing one line, and that provider is there only by its row", () =>
  Effect.gen(function*() {
    const another = { ...provider, id: "another-key", reached_by: { ...provider.reached_by, provider: "path-another" } }
    const now = "  writer: { model: model-a, effort: high, pool: main }"
    const then = "  writer: { model: model-c, effort: high, pool: third }"
    // As the owner has it: a line for each role
    const project = printYaml(defaultProject).replace(/^ {2}writer:\n(?: {4}.*\n)+/m, `${now}\n`)
    const world = yield* makeWorld({ inside: outsideTemporary, records: { ...recordsOf(first), ...recordsOf(second), "project.yaml": project } })
    const outside = join(world.project, "outside.txt")
    const model = yield* makeModelServer({
      sessions: [...ctosOf([first, second]), ...workersOf(first, outside), ...workersOf(second, outside)]
    })
    yield* Effect.gen(function*() {
      const files = yield* Files
      const providers = Effect.gen(function*() {
        yield* keepKey(world.mstackHome, "third", "not-a-key-of-another")
        return yield* signedIn(world, [provider, another], (all) => ({
          ...all,
          accounts: [...all.accounts, { id: "third", provider: another.id, identity: "t***@example.com", key: "file:third" }],
          pools: { ...all.pools, third: { account: "third", projects: "all" } }
        }))
      })
      const dsh = yield* startDsh(world, model.url, undefined, {
        providers,
        own: { "path-another": { api: "openai-responses", baseURL: `${model.url}/v1`, models: [{ id: "model-c", contextWindow: 200_000, maxTokens: 8000, efforts: ["high"] }] } }
      })
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(waitUntilMerged(first))

      const before = yield* world.git("show", "mstack/records:project.yaml")
      expect(before).toContain(now)
      yield* world.commitRecords({ "project.yaml": `${before.replace(now, then)}\n` }, "The writer works with another provider")
      yield* confirm(world, second)
      yield* dsh.unlessItEnds(waitUntilMerged(second))

      const how = (session: string) => [...new Set(model.requestsOf(session).map(({ credential, form, model }) => `${form} ${model} ${credential}`))]
      expect(how(writer)).toEqual([`messages model-a ${keys.main}`])
      expect(how(`writer/${second.change}`)).toEqual(["responses model-c not-a-key-of-another"])
      expect(how(`reviewer/${second.change}`)).toEqual([`messages model-b ${keys.main}`])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)
