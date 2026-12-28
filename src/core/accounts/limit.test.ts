import { assert, describe, it } from "@effect/vitest"
import type { AccountWindowRow } from "../schema/tables/index.ts"
import { planHour, quietUntil, shareNow } from "./limit.ts"

const at = (time: string) => Date.parse(time)
const now = at("2026-12-23T12:00:00.000Z")

describe("the hours of a request", () => {
  const until = (between: readonly [string, string], time_zone: string, time: string) =>
    quietUntil({ not_between: between as never, time_zone: time_zone as never }, at(time))

  it("hold from the first one until the second one, also over midnight", () => {
    const night = (time: string) => until(["22:00", "08:00"], "UTC", time)
    assert.isUndefined(night("2026-12-23T21:59:59.999Z"))
    assert.strictEqual(night("2026-12-23T22:00:00.000Z"), "2026-12-24T08:00:00.000Z")
    assert.strictEqual(night("2026-12-24T03:10:20.000Z"), "2026-12-24T08:00:00.000Z")
    assert.strictEqual(night("2026-12-24T07:59:59.999Z"), "2026-12-24T08:00:00.000Z")
    assert.isUndefined(night("2026-12-24T08:00:00.000Z"))
    assert.strictEqual(until(["09:00", "18:00"], "UTC", "2026-12-23T12:30:00.000Z"), "2026-12-23T18:00:00.000Z")
    assert.isUndefined(until(["09:00", "18:00"], "UTC", "2026-12-23T18:00:00.000Z"))
  })

  it("are the ones of the owner's computer, and not of UTC", () => {
    assert.isUndefined(until(["22:00", "08:00"], "America/Argentina/Buenos_Aires", "2026-12-24T00:30:00.000Z"))
    assert.strictEqual(until(["22:00", "08:00"], "America/Argentina/Buenos_Aires", "2026-12-24T01:30:00.000Z"), "2026-12-24T11:00:00.000Z")
  })

  it("end at the hour of the clock on the nights when it changes", () => {
    // Madrid goes from 02:00 to 03:00 on 28 March 2027, and from 03:00 to 02:00 on 31 October
    assert.strictEqual(until(["22:00", "08:00"], "Europe/Madrid", "2027-03-27T21:30:00.000Z"), "2027-03-28T06:00:00.000Z")
    assert.strictEqual(until(["22:00", "08:00"], "Europe/Madrid", "2027-10-30T20:30:00.000Z"), "2027-10-31T07:00:00.000Z")
    // An hour that is not there that night: it is over when the clock has jumped it
    const jumped = until(["22:00", "02:30"], "Europe/Madrid", "2027-03-27T21:30:00.000Z")!
    assert.isUndefined(until(["22:00", "02:30"], "Europe/Madrid", jumped))
    assert.isBelow(at(jumped), at("2027-03-28T02:00:00.000Z"))
  })

  it("with no hours nothing holds", () => {
    assert.isUndefined(quietUntil({ not_between: null, time_zone: "UTC" as never }, now))
  })
})

const row = (more: Partial<Record<keyof AccountWindowRow, unknown>> = {}) => ({
  account: "plan-1", window: "week", minutes: 10_080, used_percent: 50, amount: null, currency: null,
  resets_at: "2026-12-27T10:00:00.000Z", read_at: "2026-12-23T11:55:00.000Z", source: "a-reader", error: null, ...more
}) as unknown as AccountWindowRow

describe("a share of the week", () => {
  it("holds at that percent or over, until the week starts again", () => {
    assert.deepStrictEqual(shareNow(50.5, [row()], now), { _tag: "Free" })
    assert.deepStrictEqual(shareNow(50, [row()], now), { _tag: "Reached", until: "2026-12-27T10:00:00.000Z" as never })
    // The window of some hours, and what mstack counts by itself, say nothing of the week
    assert.deepStrictEqual(shareNow(60, [row(), row({ window: "5 h", minutes: 300, used_percent: 100 }), row({ window: "month", source: "counted", used_percent: 99 })], now), { _tag: "Free" })
  })

  it("goes on at the reset, although the last reading is of the week before", () => {
    const old = row({ used_percent: 90, resets_at: "2026-12-23T11:30:00.000Z", read_at: "2026-12-23T11:20:00.000Z" })
    assert.deepStrictEqual(shareNow(50, [old], now), { _tag: "Free" })
    // It is read every ten minutes, and it still says the same: nobody used the account since then
    assert.deepStrictEqual(shareNow(50, [row({ ...old, read_at: "2026-12-23T11:58:00.000Z" })], now), { _tag: "Free" })
    assert.deepStrictEqual(shareNow(50, [row({ ...old, read_at: "2026-12-24T11:58:00.000Z" })], at("2026-12-24T12:00:00.000Z")), { _tag: "Free" })
  })

  it("with a reading of more than an hour ago nobody knows, and it holds", () => {
    const old = row({ used_percent: 1, read_at: "2026-12-23T10:59:59.000Z", error: "it did not answer" })
    assert.deepStrictEqual(shareNow(50, [old], now), { _tag: "NotRead", since: "2026-12-23T10:59:59.000Z" as never, why: "it did not answer" })
    assert.strictEqual(shareNow(50, [row({ used_percent: 1, read_at: "2026-12-23T11:00:00.000Z" })], now)._tag, "Free")
    assert.strictEqual(shareNow(50, [], now)._tag, "NotRead")
    assert.strictEqual(shareNow(50, [row({ used_percent: null })], now)._tag, "NotRead")
    // A reset counts as a reading, and an hour after it too much was not read
    assert.strictEqual(shareNow(50, [row({ resets_at: "2026-12-23T10:30:00.000Z", read_at: "2026-12-23T10:20:00.000Z" })], now)._tag, "NotRead")
  })

  it("an account that was read and has no week used nothing of it", () => {
    const short = row({ window: "5 h", minutes: 300 })
    assert.strictEqual(shareNow(50, [short], now)._tag, "Free")
    // An amount beside it is not a window that nobody knows
    const saved = row({ window: "saved resets", minutes: null, used_percent: null, amount: 1, resets_at: null })
    assert.strictEqual(shareNow(50, [short, saved], now)._tag, "Free")
    assert.strictEqual(shareNow(50, [saved], now)._tag, "NotRead")
    assert.strictEqual(shareNow(50, [row({ ...short, error: "it did not answer" })], now)._tag, "NotRead")
    assert.strictEqual(shareNow(50, [row({ window: "second window", minutes: null })], now)._tag, "NotRead")
  })
})

it("the hour that a plan gives is the last of the windows that are full", () => {
  const short = row({ window: "5 h", minutes: 300, used_percent: 100, resets_at: "2026-12-23T14:00:00.000Z" })
  assert.strictEqual(planHour([row(), short], now), "2026-12-23T14:00:00.000Z")
  assert.strictEqual(planHour([row({ used_percent: 100 }), short], now), "2026-12-27T10:00:00.000Z")
  assert.isUndefined(planHour([row()], now))
  assert.isUndefined(planHour([row({ ...short, resets_at: "2026-12-23T11:00:00.000Z" })], now))
})
