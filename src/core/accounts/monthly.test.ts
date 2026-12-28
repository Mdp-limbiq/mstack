import { assert, describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { accounts as someAccounts } from "../records/fixtures/machine.ts"
import { AccountId } from "../schema/ids.ts"
import { Accounts, Credentials } from "../services/accounts.ts"
import { MachineStore } from "../services/store.ts"
import { layerMachine } from "./fixtures/computer.ts"
import { setMonthly } from "./fixtures/limit.ts"
import { costOfRequest, endOfMonth, isHeldByMonth, keepMonth, keyNamed, monthRow } from "./monthly.ts"
import type { Key } from "./monthly.ts"
import { layerAccountsWith } from "./service.ts"

const id = AccountId.make("key-1")
const key = someAccounts.accounts.find((one) => one.id === "key-1") as unknown as Key
const noCredentials = Layer.succeed(Credentials, {
  current: () => Effect.die("not here"),
  refused: () => Effect.void,
  keep: () => Effect.void,
  isThere: () => Effect.succeed(true),
  remove: () => Effect.void
})
const computer = () => layerAccountsWith(() => undefined).pipe(Layer.provide(noCredentials), Layer.provideMerge(layerMachine()))

const state = Effect.flatMap(MachineStore, (machine) => machine.row("account_state", { account: id }))
const month = Effect.flatMap(MachineStore, (machine) => machine.row("account_window", monthRow(id)))
const january = endOfMonth(Date.parse("2026-12-23T12:00:00.000Z"), Intl.DateTimeFormat().resolvedOptions().timeZone)

describe("the month of a key", () => {
  it("ends at the midnight of the owner's clock, also at the end of the year and when that night changes the hour", () => {
    assert.strictEqual(endOfMonth(Date.parse("2026-12-23T12:00:00Z"), "America/Bogota"), "2027-01-01T05:00:00.000Z")
    assert.strictEqual(endOfMonth(Date.parse("2026-11-15T12:00:00.345Z"), "UTC"), "2026-12-01T00:00:00.000Z")
    // It is already January there
    assert.strictEqual(endOfMonth(Date.parse("2026-12-31T20:00:00Z"), "Asia/Tokyo"), "2027-01-31T15:00:00.000Z")
    // The clock moved in the last days of October
    assert.strictEqual(endOfMonth(Date.parse("2026-10-02T12:00:00Z"), "Europe/Madrid"), "2026-10-31T23:00:00.000Z")
    assert.strictEqual(endOfMonth(Date.parse("2026-03-02T12:00:00Z"), "Europe/Madrid"), "2026-03-31T22:00:00.000Z")
  })

  it("a request costs what its tokens cost, and what has no price of the cache costs as any other", () => {
    const used = { in: 1_000_000, cached: 2_000_000, written: 1_000_000, out: 500_000 }
    assert.closeTo(costOfRequest(used, { input: 2, output: 10, cached: 0.1, written: 2.5 }), 2 + 0.2 + 2.5 + 5, 1e-9)
    assert.closeTo(costOfRequest(used, { input: 2, output: 10 }), 2 + 4 + 2 + 5, 1e-9)
  })

  it.effect("adds each request, and the one that reaches the limit closes the account until the month ends", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* keepMonth(key, { usd: 12.4 })).toEqual({ spent: 12.4, most: 20, until: january, isReached: false })
      expect(yield* state).toBeUndefined()
      expect((yield* keepMonth(key, { usd: 7.6 })).isReached).toBe(true)
      expect(yield* state).toMatchObject({ state: "spent", resets_at: january, next_try_at: january })
      expect(yield* month).toMatchObject({ window: "month", amount: 20, currency: "USD", source: "counted", resets_at: january })
    }).pipe(Effect.provide(computer())))

  it.effect("two requests at the same time are both counted", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* Effect.all(Array.from({ length: 20 }, () => keepMonth(key, { usd: 0.5 })), { concurrency: "unbounded" })
      expect((yield* month)?.amount).toBe(10)
    }).pipe(Effect.provide(computer())))

  it.effect("an answer that was good does not open what the month closed, and neither does a check", () =>
    Effect.gen(function*() {
      yield* setClock()
      const accounts = yield* Accounts
      yield* keepMonth(key, { usd: 25 })
      yield* accounts.turnEnded(id, { _tag: "Good" })
      yield* accounts.opened(id)
      expect(yield* state).toMatchObject({ state: "spent", resets_at: january })
      assert.isTrue(isHeldByMonth(yield* state, yield* month))
    }).pipe(Effect.provide(computer())))

  it.effect("does not open an account that its provider closed", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* keepMonth(key, { usd: 1 })
      yield* (yield* Accounts).turnEnded(id, { _tag: "Spent", code: "no-credit", resets_at: null })
      yield* keepMonth(key)
      yield* setMonthly(id, 90)
      expect((yield* state)?.state).toBe("spent")
      assert.isFalse(isHeldByMonth(yield* state, yield* month))
    }).pipe(Effect.provide(computer())))

  it.effect("a new month begins at nothing and opens the account", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* keepMonth(key, { usd: 25, isSearch: true })
      yield* setClock(january)
      expect(yield* keepMonth(key)).toMatchObject({ spent: 0, isReached: false })
      expect(yield* state).toMatchObject({ state: "unknown", resets_at: null, next_try_at: null })
      expect(yield* (yield* MachineStore).rows("account_window", { account: id })).toHaveLength(1)
    }).pipe(Effect.provide(computer())))

  it.effect("what the searches cost is a part of the month, and it is kept apart too", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* keepMonth(key, { usd: 1 })
      yield* keepMonth(key, { usd: 0.25, isSearch: true })
      const rows = yield* (yield* MachineStore).rows("account_window", { account: id }, { order: ["window"] })
      expect(rows.map(({ amount, window }) => [window, amount])).toEqual([["month", 1.25], ["searches", 0.25]])
    }).pipe(Effect.provide(computer())))
})

describe("a new limit", () => {
  it.effect("under what was spent closes the account at once", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* keepMonth(key, { usd: 12 })
      yield* setMonthly(id, 10)
      expect(yield* state).toMatchObject({ state: "spent", resets_at: january })
    }).pipe(Effect.provide(computer())))

  it.effect("is refused for a plan, and for an account that is not there", () =>
    Effect.gen(function*() {
      const { accounts } = yield* (yield* Accounts).file
      expect(yield* Effect.flip(keyNamed(accounts, AccountId.make("plan-1")))).toMatchObject({ rule: "not-a-key" })
      const none = yield* Effect.flip(keyNamed(accounts, AccountId.make("key-9")))
      expect(none).toMatchObject({ rule: "not-a-key", satisfy: "Name one that it has: key-1, key-2, small-1" })
    }).pipe(Effect.provide(computer())))
})
