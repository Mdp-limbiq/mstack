import { Effect } from "effect"
import { rowOf } from "../../core/duties/state/waits.ts"
import type { DutyStateRow } from "../../core/schema/tables/index.ts"
import type { ProjectWrites } from "../../core/services/store.ts"
import type { PassedTo } from "./passed-to.ts"
import { escalated } from "./task.ts"
import type { Task } from "./task.ts"

/** It goes to the role above, with what was tried, in the transaction that counts the last attempt. */
const passUp = Effect.fnUntraced(function*(tx: ProjectWrites, { duty, who }: Task, up: PassedTo, attempt: number) {
  const row = (yield* tx.row("duty_state", { duty: duty.id, revision: duty.revision })) ?? rowOf(duty)
  const waits_since = row.waits_for === "cto" ? row.waits_since : tx.at
  yield* tx.put("duty_state", { ...row, attempt, waits_for: "cto", waits_since, passed_to: up.to })
  yield* tx.send(escalated(duty, { ...up, by: who, attempt }))
})

/** Whether it is as it was when it was read. Meanwhile somebody may have given it again, or it passed up. */
const isAsRead = ({ duty }: Task, row: Pick<DutyStateRow, "given" | "attempt">) => row.given === duty.given && row.attempt === duty.attempt

/** One attempt more, that did not do it. `up` is the role above, for the last one. */
export const countAttempt = Effect.fnUntraced(function*(tx: ProjectWrites, task: Task, up: PassedTo | undefined) {
  const { duty } = task
  const row = (yield* tx.row("duty_state", { duty: duty.id, revision: duty.revision })) ?? rowOf(duty)
  if (!isAsRead(task, row)) return
  const attempt = row.attempt + 1
  if (attempt % task.attempts !== 0) return yield* tx.put("duty_state", { ...row, attempt })
  if (up === undefined) return
  yield* passUp(tx, task, up, attempt)
})

/** Whoever has it cannot go on, so its attempts are over at once. */
export const giveUp = Effect.fnUntraced(function*(tx: ProjectWrites, task: Task, up: PassedTo) {
  const { attempt, id, revision } = task.duty
  const row = yield* tx.row("duty_state", { duty: id, revision })
  if (row === undefined || isAsRead(task, row)) yield* passUp(tx, task, up, attempt - task.used + task.attempts)
})
