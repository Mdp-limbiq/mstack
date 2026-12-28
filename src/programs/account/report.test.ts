import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { architectureFiles, dates, datesAgain, worked } from "../../core/accounts/fixtures/architecture-work.ts"
import { change, layerTeam, opens, teamFiles, thatIsRead } from "../../core/accounts/fixtures/team.ts"
import { dutyId } from "../../core/schema/duties.ts"
import { sha256 } from "../../core/schema/hash.ts"
import { Address } from "../../core/schema/address.ts"
import { AccountId, Time, Uuid } from "../../core/schema/ids.ts"
import type { UsageRow } from "../../core/schema/tables/index.ts"
import { Store } from "../../core/services/store.ts"
import type { Caller } from "../../core/program/caller.ts"
import { act, generalCto, read } from "../owner-side/fixtures/desk.ts"
import report from "./report.ts"

const owner: Caller = { _tag: "Owner", inputIsTerminal: true }
const at = Time.make("2026-12-23T10:00:00.000Z")

const uuid = (number: number) => Uuid.make(`00000000-0000-4000-8000-${String(number).padStart(12, "0")}`)
let turn = 0
const turns = (role: string, model: string, name: string | null, [tokens_in, tokens_cached, tokens_out]: readonly [number, number, number], more: Partial<UsageRow> = {}) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("usage", { session: uuid(turn += 1), turn: 1, purpose: "turn", account: AccountId.make("plan-1"), model, role: role as never, change: name as never, tokens_in, tokens_cached, tokens_written: 0, tokens_out, searches: 0, at, ...more })))

const review = (subject: string, state: "passed" | "failed", round = 1) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      tx.insert("review", {
        id: uuid(turn += 1), subject_kind: "change", subject: subject as never, submission: 1 as never, architecture_rev: null, mode: null, point: null, round: round as never,
        scope: "full" as never, session: uuid(1), state, text_path: null, text_sha256: null, at
      })))

const million = 1_000_000
const providers = [
  { ...thatIsRead[0]!, prices: null },
  { ...thatIsRead[1]!, prices: { "model-a": { input: 2, cached: 0.5, output: 10 }, "model-b": { input: 1, output: 4 } } }
]
const layer = layerTeam(teamFiles(null), { providers })

const work = Effect.gen(function*() {
  yield* setClock()
  yield* opens(change("dates", null), change("tax", null))
  yield* turns("writer", "model-a", "dates", [million, 0, million])
  yield* turns("writer", "model-a", "dates", [0, 2 * million, 0])
  yield* turns("writer", "model-c", "tax", [500, 0, 0])
  yield* turns("reviewer", "model-b", "dates", [million, 0, 0])
  yield* review("dates", "failed")
  yield* review("dates", "passed", 2)
  yield* review("tax", "passed")
})

describe("account report", () => {
  it.effect("by role: what each one used, what it cost, and the same tokens at the price of each model that has one", () =>
    Effect.gen(function*() {
      yield* work
      // The ones that mstack brings are there too
      const rows = (yield* act(report, "only", {}, { caller: generalCto })).filter(({ model }) => model === null || model.startsWith("model-"))
      assert.deepStrictEqual(rows.map(({ model, role, usd }) => [role, model, usd]), [
        ["reviewer", null, 1],
        ["reviewer", "model-a", 2],
        ["reviewer", "model-b", 1],
        // A part of it is of a model with no price, so its cost is not known
        ["writer", null, null],
        ["writer", "model-a", 13.001],
        // What was read from the cache has no price for it, so it costs as any other: the month of a key counts the same
        ["writer", "model-b", 7.0005]
      ])
      assert.deepInclude(rows[3], { tokens_in: million + 500, tokens_cached: 2 * million, tokens_out: million })
      assert.match(yield* read(report, "only", {}, { caller: owner }), /^writer +its own models +1,000,500 +2,000,000 +0 +1,000,000 +0 +\?$/m)
    }).pipe(Effect.provide(layer)))

  it.effect("by model: also the changes that it wrote and how many passed their first review", () =>
    Effect.gen(function*() {
      yield* work
      const rows = yield* act(report, "only", { by: "model" }, { caller: owner })
      assert.deepStrictEqual(
        rows.map(({ changes, first_reviews, first_reviews_passed, model, usd }) => [model, usd, changes, first_reviews_passed, first_reviews]),
        [["model-a", 13, 1, 0, 1], ["model-b", 1, 0, 0, 0], ["model-c", null, 1, 1, 1]]
      )
      assert.match(yield* read(report, "only", { by: "model" }, { caller: owner }), /model-a .*13\.00 +1 +0 of 1/)
    }).pipe(Effect.provide(layer)))

  it.effect("by architecture: its kind, its level, its sessions, and three figures apart, with what they cost", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      const rows = yield* act(report, "only", { by: "architecture" }, { caller: generalCto })
      assert.deepStrictEqual(
        rows.map((one) => [one["architecture"], one["architecture_kind"], one["level"], one["sessions"], one["tokens_in"], one["tokens_written"], one["tokens_out"], one["tokens_cached"]]),
        [[dates, "target", 2, 6, 11_111_111, 110, 22_222_222, 11_000], [datesAgain, "change", 1, 1, 7, 700, 7_000, 70]]
      )
      // 11,100,221 in at 2, 11,000 of the cache at 0.5 and 22,200,222 out at 10. The two readings: 11,000 in at 1 and 22,000 out at 4
      assert.closeTo(rows[0]!["usd"] as number, 22.200442 + 0.0055 + 222.00222 + 0.011 + 0.088, 1e-4)
      const text = yield* read(report, "only", { by: "architecture" }, { caller: owner })
      assert.match(text, /^architecture +kind +level +sessions +in, not in the cache +out +in, from the cache +USD$/m)
      assert.match(text, /^2026-12-20-dates +target +2 +6 +11,111,221 +22,222,222 +11,000 +244\.31$/m)
      // The lines of the others are as they were
      assert.notProperty((yield* act(report, "only", {}, { caller: owner }))[0], "architecture")
      const error = yield* Effect.flip(act(report, "only", { waits: true, by: "architecture" }, { caller: owner }))
      assert.strictEqual((error as { readonly _tag: string })._tag, "Misused")
    }).pipe(Effect.provide(layerTeam(teamFiles(null, architectureFiles), { providers }))))

  it.effect("counts the scouts, the summaries and the searches, with what the provider of the account charges for them", () =>
    Effect.gen(function*() {
      yield* setClock()
      const session = uuid(turn += 1)
      const key = { session, account: AccountId.make("key-1") }
      yield* turns("writer", "model-a", "dates", [0, 0, 0], { ...key, tokens_written: million })
      yield* turns("writer", "model-a", "dates", [million, 0, 0], { ...key, purpose: "scout" })
      yield* turns("writer", "model-a", "dates", [million, 0, 0], { ...key, purpose: "summary" })
      yield* turns("writer", "model-a", "dates", [0, 0, 0], { ...key, purpose: "search", searches: 3 })
      // With a plan, what it would have cost with the first key that has a price
      yield* turns("reviewer", "model-a", "dates", [million, 0, 0], { searches: 1 })
      const rows = (yield* act(report, "only", {}, { caller: owner })).filter(({ model }) => model === null)
      // 3 + 4 + 4 + 3 of 0.25, and 2 + 1 of 0.5
      assert.deepStrictEqual(rows.map(({ role, usd }) => [role, usd]), [["reviewer", 2.5], ["writer", 11.75]])
      assert.deepInclude(rows[1], { tokens_in: 2 * million, tokens_cached: 0, tokens_written: million, tokens_out: 0, searches: 3 })
      assert.match(yield* read(report, "only", { by: "model" }, { caller: owner }), /^model +in +from the cache +into the cache +out +searches +USD/m)
    }).pipe(Effect.provide(layerTeam(teamFiles(null), {
      providers: [
        { ...thatIsRead[1]!, id: "first", search: { usd: 0.5 }, prices: { "model-a": { input: 2, output: 10 } } },
        { ...thatIsRead[1]!, id: "its-own", search: { usd: 0.25 }, prices: { "model-a": { input: 4, written: 3, output: 10 } } }
      ],
      accounts: { accounts: [{ id: AccountId.make("key-1"), provider: "its-own", identity: "k***@example.com" as never, key: "file:key-1" as never, monthly_usd: 20 as never }], pools: {} }
    }))))

  it.effect("a turn whose longest request may have passed a tier costs the price of the tier, and compares only with what this computer reaches", () =>
    Effect.gen(function*() {
      yield* setClock()
      // Together they pass it, and by itself only the third one may have
      for (const tokens of [80_000, 90_000, 110_000]) yield* turns("writer", "tiers", "dates", [0, tokens, 0], { account: AccountId.make("key-1") })
      // What fits in the model is under its tier, so no request of these passed it
      yield* turns("reviewer", "narrow", "dates", [0, million, 0], { account: AccountId.make("key-1") })
      const rows = yield* act(report, "only", {}, { caller: owner })
      assert.deepStrictEqual(rows.filter(({ model }) => model === null).map(({ role, usd }) => [role, usd]), [["reviewer", 1], ["writer", 0.17 + 1.1]])
      assert.deepStrictEqual([...new Set(rows.map(({ model }) => model))], [null, "tiers", "narrow"])
    }).pipe(Effect.provide(layerTeam(teamFiles(null), {
      providers: [
        { ...thatIsRead[1]!, prices: { tiers: { input: 1, output: 1, tiers: [{ over: 100_000, input: 10, output: 10 }] }, narrow: { input: 1, output: 1, window: 50_000, tiers: [{ over: 60_000, input: 10, output: 10 }] } } }
      ],
      accounts: { accounts: [{ id: AccountId.make("key-1"), provider: "keys", key: "file:key-1" as never, monthly_usd: 20 as never }], pools: {} }
    }))))

  it.effect("with --waits, the hours that each role waited for quota, and only by role", () =>
    Effect.gen(function*() {
      yield* work
      const waited = (kind: "write" | "review", subject: string, address: string, ended: string, seconds: number, waits_for: "account" | "check") => {
        const duty = dutyId({ kind, subject: subject as never, address: Address.make(address) })
        return Effect.flatMap(Store, (store) => store.transaction((tx) =>
          tx.insert("event", { seq: (turn += 1) as never, at: Time.make(ended), actor: "supervise" as never, kind: "duty.waited", subject: duty, data: { duty, role: "writer", waits_for, seconds } as never })))
      }
      yield* waited("write", "dates", "writer/dates", "2026-12-23T10:00:00.000Z", 7200, "account")
      // Of the same one, at the same time
      yield* waited("write", "tax", "writer/dates", "2026-12-23T10:30:00.000Z", 3600, "account")
      yield* waited("write", "dates", "writer/dates", "2026-12-23T11:00:00.000Z", 3600, "check")
      yield* (yield* Store).transaction((tx) =>
        tx.insert("duty_state", {
          duty: dutyId({ kind: "write", subject: "tax" as never, address: Address.make("writer/tax") }), revision: sha256("tax"), since: at, given: 0, attempt: 0,
          waits_for: "account", waits_since: Time.make("2026-12-23T11:00:00.000Z"), passed_to: null
        }))
      const rows = (yield* act(report, "only", { waits: true }, { caller: owner })).filter(({ model }) => model === null)
      assert.deepStrictEqual(rows.map(({ hours_waited, role }) => [role, hours_waited]), [["reviewer", 0], ["writer", 3.5]])
      assert.include(yield* read(report, "only", { waits: true }, { caller: owner }), "hours waited")
      const error = yield* Effect.flip(act(report, "only", { waits: true, by: "model" }, { caller: owner }))
      assert.strictEqual((error as { readonly _tag: string })._tag, "Misused")
      // And it is in no tool of a role
      assert.isFalse("waits" in (yield* act(report, "only", {}, { caller: owner }))[0]!)
    }).pipe(Effect.provide(layer)))

  it.effect("says that nothing was used", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* read(report, "only", {}, { caller: owner })).trimEnd(), "Nothing was used yet.")
    }).pipe(Effect.provide(layer)))
})
