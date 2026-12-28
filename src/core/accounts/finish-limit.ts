import { Effect, Schema } from "effect"
import type { Project } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { AccountId, Amount, Text } from "../schema/ids.ts"
import type { Time, Uuid } from "../schema/ids.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import type { KeptCall } from "../services/call-log.ts"
import type { ProjectStore } from "../services/store.ts"
import type { AccountsFile } from "./file.ts"
import { withMonthly } from "./monthly.ts"
import { recordsOf } from "./project-parts.ts"

// How `account limit` ends. The file and the record are two places, so an intent says both before the first one is written,
// as with a change of account: finish-use.ts.

export const LimitPlan = Schema.Struct({
  limit_of: AccountId,
  before: Amount,
  now: Amount,
  /** What the owner wrote in the chat. Null: they were at their keyboard. */
  words: Schema.NullOr(Text)
})
export type LimitPlan = typeof LimitPlan.Type

/** The intent is of the kind `account`, and so is the one of a change of account. */
export const isLimit = ({ data }: IntentRow) => typeof data === "object" && data !== null && "limit_of" in data

/** The row of the log, and the end of the intent. Once each, also when it was cut between them. */
export const recordLimit = Effect.fnUntraced(function*(
  project: Project,
  store: ProjectStore,
  { at, id }: { readonly id: Uuid; readonly at: Time },
  { limit_of, now, words }: LimitPlan,
  { isOver = false, kept }: { readonly isOver?: boolean; readonly kept?: KeptCall | undefined } = {}
) {
  const subject = `account/${limit_of}`
  const records = yield* recordsOf(project)
  if (!(yield* records.decisionLog).some((row) => row.at === at && row.subject === subject)) {
    const decision = `USD ${now} a month${isOver ? ", and it changed again before this was written" : ""}`
    yield* records.write({
      message: `The owner changes the limit of ${limit_of}: ${decision}`,
      by: "owner",
      log: [{ at, actor: "owner" as never, subject, decision, why: words ?? "The owner changed it at their terminal", evidence: "mstack account limit" }]
    })
  }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("intent", { id, done_at: null })) !== undefined) yield* tx.settle(id)
      if (kept !== undefined) yield* tx.keepCall(kept)
    }))
})

/** One that was cut, with the file held. Gives the file as it is after it. */
export const finishLimit = Effect.fnUntraced(function*(project: Project, store: ProjectStore, row: IntentRow, { opened: { accounts }, write }: AccountsFile) {
  const plan = yield* Schema.decodeUnknownEffect(LimitPlan)(row.data).pipe(
    Effect.mapError((error) => new Unavailable({ needs: `the intent ${row.id}`, says: error.message }))
  )
  const found = accounts.accounts.find(({ id }) => id === plan.limit_of)?.monthly_usd
  if (found !== plan.now && found !== plan.before) {
    // The owner said another amount after it, or took the key out of the file. Nobody knows if this one was in force, so it is said
    yield* recordLimit(project, store, row, plan, { isOver: true })
    return accounts
  }
  const next = withMonthly(accounts, plan.limit_of, plan.now)
  yield* write(next)
  yield* recordLimit(project, store, row, plan)
  return next
})
