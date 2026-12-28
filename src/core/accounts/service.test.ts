import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { countTurn } from "../admission/sessions.ts"
import { providers } from "../records/fixtures/machine.ts"
import { Unavailable } from "../schema/errors.ts"
import { AccountId, PoolId, ProjectName, ProviderId, Time } from "../schema/ids.ts"
import { Accounts, Credentials } from "../services/accounts.ts"
import { MachineStore } from "../services/store.ts"
import { layerMachine } from "./fixtures/computer.ts"
import type { Machine } from "./fixtures/computer.ts"
import type { LeftReader } from "./left.ts"
import { layerAccountsWith } from "./service.ts"

const noCredentials = Layer.succeed(Credentials, {
  current: () => Effect.die("not here"),
  refused: () => Effect.void,
  keep: () => Effect.void,
  isThere: () => Effect.succeed(true),
  remove: () => Effect.void
})

const computer = (machine?: Machine, reader?: LeftReader) =>
  layerAccountsWith((source) => source === "a-reader" && reader !== undefined ? Promise.resolve({ default: reader }) : undefined).pipe(
    Layer.provide(noCredentials),
    Layer.provideMerge(layerMachine(machine))
  )

const facturas = ProjectName.make("facturas")
const plan = AccountId.make("plan-1")

const readable = providers.providers.map((one): typeof one =>
  one.id === "plan" ? { ...one, left: { source: "a-reader", gives: ["week"], needs: "nothing", version: "1" } } : one)

describe("Accounts", () => {
  it.effect("gives the account of a pool, and the one that the owner chose by hand wins", () =>
    Effect.gen(function*() {
      const accounts = yield* Accounts
      assert.strictEqual((yield* accounts.ofPool(facturas, PoolId.make("main"))).id, "plan-1")
      yield* accounts.change((file) =>
        Effect.succeed([{ ...file, used: { [facturas]: { [ProviderId.make("plan")]: AccountId.make("plan-2") } } }, undefined] as const))
      assert.strictEqual((yield* accounts.ofPool(facturas, PoolId.make("main"))).id, "plan-2")
      assert.strictEqual((yield* accounts.ofPool(ProjectName.make("otro"), PoolId.make("main"))).id, "plan-1")
    }).pipe(Effect.provide(computer())))

  it.effect("refuses a pool that is not open for the project, and says which are", () =>
    Effect.gen(function*() {
      const no = yield* Effect.flip((yield* Accounts).ofPool(facturas, PoolId.make("theirs")))
      assert.include(no.message, "pool-not-open")
      assert.include(no.message, "main, spare, other")
    }).pipe(Effect.provide(computer())))

  it.effect("refuses an account that is not there", () =>
    Effect.gen(function*() {
      assert.include((yield* Effect.flip((yield* Accounts).now(AccountId.make("plan-9")))).message, "no-such-account")
    }).pipe(Effect.provide(computer())))

  it.effect("does not write a file that breaks its rules", () =>
    Effect.gen(function*() {
      const accounts = yield* Accounts
      const before = yield* accounts.file
      const no = yield* Effect.flip(accounts.change((file) => Effect.succeed([{ ...file, accounts: [] }, undefined] as const)))
      assert.include(no.message, "account-known")
      assert.deepStrictEqual(yield* accounts.file, before)
    }).pipe(Effect.provide(computer())))

  it.effect("two that change the file at once lose nothing", () =>
    Effect.gen(function*() {
      const accounts = yield* Accounts
      const open = (pool: string) =>
        accounts.change((file) =>
          Effect.succeed([{ ...file, pools: { ...file.pools, [PoolId.make(pool)]: { account: AccountId.make("key-1"), projects: "all" as const } } }, undefined] as const))
      yield* Effect.all(["one", "two", "three"].map(open), { concurrency: "unbounded" })
      assert.includeMembers(Object.keys((yield* accounts.file).pools), ["one", "two", "three"])
    }).pipe(Effect.provide(computer()), TestClock.withLive))

  it.effect("starts with one place, adds one for each good turn, and keeps half of what is at work when it is asked to slow down", () =>
    Effect.gen(function*() {
      const accounts = yield* Accounts
      const places = Effect.map(accounts.now(plan), ({ state }) => state.places)
      assert.strictEqual(yield* places, 1)
      yield* Effect.repeat(accounts.turnEnded(plan, { _tag: "Good" }), { times: 18 })
      assert.strictEqual(yield* places, 20)
      // The other ten were never used, so they say nothing of what it takes
      yield* Effect.replicateEffect(countTurn({ pid: 7, startedAt: "today" }, plan), 10)
      yield* countTurn({ pid: 7, startedAt: "today" }, AccountId.make("key-1"))
      yield* accounts.turnEnded(plan, { _tag: "SlowDown" })
      assert.strictEqual(yield* places, 5)
      yield* accounts.turnEnded(plan, { _tag: "SlowDown" })
      assert.strictEqual(yield* places, 2)
      yield* Effect.repeat(accounts.turnEnded(plan, { _tag: "SlowDown" }), { times: 3 })
      assert.strictEqual(yield* places, 1)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.effect("a spent one is asked again at its hour, or after the minutes of its provider when nobody says one", () =>
    Effect.gen(function*() {
      const accounts = yield* Accounts
      yield* TestClock.setTime(Date.parse("2026-12-23T10:00:00.000Z"))
      const state = Effect.map(accounts.now(plan), (now) => now.state)
      yield* accounts.turnEnded(plan, { _tag: "Spent", code: "ended", resets_at: Time.make("2026-12-24T09:00:00.000Z") })
      assert.deepInclude(yield* state, { state: "spent", resets_at: Time.make("2026-12-24T09:00:00.000Z"), next_try_at: Time.make("2026-12-24T09:00:00.000Z") })
      yield* accounts.turnEnded(plan, { _tag: "Spent", code: "ended", resets_at: null })
      assert.deepInclude(yield* state, { state: "spent", resets_at: null, next_try_at: Time.make("2026-12-23T11:00:00.000Z") })
      yield* accounts.opened(plan)
      assert.deepInclude(yield* state, { state: "open", next_try_at: null, seen_at: Time.make("2026-12-23T10:00:00.000Z") })
    }).pipe(Effect.provide(computer())))

  it.effect("keeps what is left, and when it cannot be read keeps the old figure with the reason", () => {
    let works = true
    const reader: LeftReader = () =>
      works
        ? Effect.succeed([{ window: "week", minutes: 10_080, used_percent: 40, amount: null, currency: null, resets_at: null }])
        : Effect.fail(new Unavailable({ needs: "the reader", says: "it is not signed in" }))
    return Effect.gen(function*() {
      const accounts = yield* Accounts
      assert.deepInclude((yield* accounts.readLeft(plan))[0], { window: "week", used_percent: 40, error: null, source: "a-reader" })
      works = false
      const [row] = yield* accounts.readLeft(plan)
      assert.deepInclude(row, { used_percent: 40, error: "the reader: it is not signed in" })
    }).pipe(Effect.provide(computer({ providers: readable }, reader)))
  })

  it.effect("a source that this build cannot read is written in its row, and is no error", () =>
    Effect.gen(function*() {
      const [row] = yield* (yield* Accounts).readLeft(plan)
      assert.deepInclude(row, { window: "week", used_percent: null, read_at: null })
      assert.include(row!.error, "a-reader")
      assert.lengthOf(yield* (yield* MachineStore).rows("account_window"), 1)
    }).pipe(Effect.provide(computer({ providers: readable }))))

  it.effect("a provider with nothing to read has no row", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* (yield* Accounts).readLeft(plan), [])
    }).pipe(Effect.provide(computer())))
})
