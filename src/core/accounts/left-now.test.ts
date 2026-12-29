import { assert, it } from "@effect/vitest"
import { AccountId, Time } from "../schema/ids.ts"
import type { AccountWindowRow } from "../schema/tables/index.ts"
import { leftNow } from "./left-now.ts"

const week: AccountWindowRow = {
  account: AccountId.make("plan-1"), window: "week", minutes: 10_080, used_percent: 60, amount: null, currency: null,
  resets_at: Time.make("2026-12-27T10:00:00.000Z"), read_at: Time.make("2026-12-23T12:00:00.000Z"), source: "a-reader", error: null
}
const short = { ...week, window: "5 h", minutes: 300, used_percent: 97, resets_at: Time.make("2026-12-23T14:00:00.000Z") }
const month = {
  ...week, account: AccountId.make("key-1"), window: "month", minutes: null, source: "counted", used_percent: null,
  amount: 9.70, currency: "USD", resets_at: Time.make("2027-01-01T00:00:00.000Z")
}

it("97 percent used leaves 3, and the five hours or the week rules by which has less left", () => {
  const first = leftNow([short, week], undefined)
  assert.deepStrictEqual(first.windows.map(({ left_percent }) => left_percent), [3, 40])
  assert.deepStrictEqual(first.ruling, { window: "5 h", left_percent: 3, resets_at: short.resets_at })
  const second = leftNow([{ ...short, used_percent: 3 }, week], undefined)
  assert.deepStrictEqual(second.ruling, { window: "week", left_percent: 40, resets_at: week.resets_at })
})

it("a counted month leaves 3 percent at 9.70 of 10, zero over the limit and no figure without a limit", () => {
  assert.deepStrictEqual(leftNow([month], 10).ruling, { window: "month", left_percent: 3, resets_at: month.resets_at })
  const over = leftNow([{ ...month, amount: 11 }], 10)
  assert.deepInclude(over.windows[0], { used_percent: 110, left_percent: 0 })
  assert.strictEqual(over.ruling.left_percent, 0)
  assert.strictEqual(leftNow([{ ...month, amount: 0 }], 0).ruling.left_percent, 0)
  assert.isNull(leftNow([month], undefined).windows[0]!.left_percent)
})

it("amounts and the cost of searches never rule", () => {
  const amounts = ["credits", "saved resets", "balance"].map((window) => ({ ...month, window, source: "a-reader" }))
  const only = leftNow([...amounts, { ...month, window: "searches" }], 10)
  assert.deepStrictEqual(only.windows.map(({ left_percent }) => left_percent), [null, null, null, null])
  assert.deepStrictEqual(only.ruling, { window: null, left_percent: null, resets_at: null })
  assert.strictEqual(leftNow([...amounts, month], 10).ruling.window, "month")
})
