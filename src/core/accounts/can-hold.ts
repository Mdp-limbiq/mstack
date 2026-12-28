import { Clock, Effect } from "effect"
import { Refused } from "../schema/errors.ts"
import type { AccountId } from "../schema/ids.ts"
import type { Provider } from "../schema/machine/index.ts"
import type { AccountWindowRow } from "../schema/tables/index.ts"
import { Accounts } from "../services/accounts.ts"
import { shareNow, weekOf } from "./limit.ts"
import { readAccountsOfTable } from "./who-uses.ts"

const refuse = (says: string) =>
  new Refused({
    rule: "request-limit",
    says: `A share of the plan cannot be held here: ${says}`,
    satisfy: "Hours can be held: give `not_between` with two of them, such as [\"22:00\", \"08:00\"], if that is what the owner wants. If not, the request goes with no limit"
  })

const isKnown = (windows: ReadonlyArray<AccountWindowRow>, now: number) => {
  const week = weekOf(windows)
  return week !== undefined && week.error === null && week.used_percent !== null && shareNow(100, windows, now)._tag !== "NotRead"
}

/** Why what is used of the week of this plan is not known here. Undefined when it is. It is read when the last reading is old. */
export const whyNotKnown = Effect.fnUntraced(function*(id: AccountId, { left, left_why }: Provider) {
  const accounts = yield* Accounts
  const now = yield* Clock.currentTimeMillis
  if (isKnown((yield* accounts.now(id)).windows, now)) return undefined
  if (left === null) return left_why ?? "nothing reads it"
  const windows = yield* accounts.readLeft(id)
  if (isKnown(windows, now)) return undefined
  return windows.find(({ error }) => error !== null)?.error ?? "it gives no week"
})

/** A limit that nobody could look at would be accepted and then stop everything. So it is looked at before the owner confirms it. */
export const refuseShareThatCannotBeRead = Effect.gen(function*() {
  const plans = (yield* readAccountsOfTable).filter(({ provider }) => provider?.paid === "plan")
  if (plans.length === 0) return yield* refuse("no role of this project works with a plan")
  for (const { account: { id }, provider } of plans) {
    const why = yield* whyNotKnown(id, provider!)
    if (why !== undefined) return yield* refuse(`what is used of the week of ${id} is not known (${why})`)
  }
})
