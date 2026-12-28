import { Effect } from "effect"
import { ProjectName } from "../../core/schema/ids.ts"
import type { AccountId, PoolId } from "../../core/schema/ids.ts"
import { Place } from "../../core/program/place.ts"
import { Accounts } from "../../core/services/accounts.ts"
import type { EndOfTurn } from "../../core/services/host.ts"
import { MachineStore, Store } from "../../core/services/store.ts"

// The account of a session, and what a turn says of it.

export const accountOf = Effect.fnUntraced(function*(pool: PoolId) {
  const { name } = yield* (yield* Place).project
  return (yield* (yield* Accounts).ofPool(ProjectName.make(name), pool)).id
})

/**
 * After a turn. The first time of each stop it is an event, and the first good answer after it is another one. Gives whether
 * it is spent since now.
 */
export const accountAfter = Effect.fnUntraced(function*(account: AccountId, end: EndOfTurn) {
  // A turn that was cut, or that failed for something else, says nothing of its account
  if (end._tag !== "Quota" && end._tag !== "Ended") return false
  const machine = yield* MachineStore
  const store = yield* Store
  const wasSpent = (yield* machine.row("account_state", { account, state: "spent" })) !== undefined
  yield* (yield* Accounts).turnEnded(account, end._tag === "Quota" ? { _tag: "Spent", code: end.code, resets_at: end.resets_at } : { _tag: "Good" })
  const isSpent = end._tag === "Quota"
  if (wasSpent === isSpent) return false
  yield* store.transaction((tx) =>
    isSpent
      ? tx.event({ actor: "supervisor", kind: "account.spent", subject: account, data: { account, code: end.code } })
      : tx.event({ actor: "supervisor", kind: "account.open", subject: account, data: { account } }))
  return isSpent
})
