import { Effect } from "effect"
import { endWait, keepWait } from "../../core/duties/state/waits.ts"
import type { WaitsFor } from "../../core/schema/duties.ts"
import { Duties } from "../../core/services/duties.ts"
import { Store } from "../../core/services/store.ts"
import type { Task } from "./task.ts"

/** Writes why each one waits, or that it does not. The ones that passed up have theirs. */
export const keepWaits = Effect.fnUntraced(function*(tasks: ReadonlyArray<Task>, waitsOf: (task: Task) => WaitsFor | null) {
  const store = yield* Store
  const known = new Map((yield* store.rows("duty_state", { waits_for: { not: null } })).map(({ duty, revision, waits_for }) => [`${duty} ${revision}`, waits_for]))
  const other = tasks.filter((task) => !task.passed && (known.get(`${task.duty.id} ${task.duty.revision}`) ?? null) !== waitsOf(task))
  if (other.length === 0) return
  yield* store.transaction((tx) => Effect.forEach(other, (task) => keepWait(tx, task.duty, waitsOf(task)), { discard: true }))
})

/** What waited or passed up, and is not owed any more. A kind that cannot be known now is left as it is. */
export const closeOldWaits = Effect.fnUntraced(function*(tasks: ReadonlyArray<Task>) {
  const store = yield* Store
  const duties = yield* Duties
  const now = new Set(tasks.map(({ duty }) => `${duty.id} ${duty.revision}`))
  const rows = [...yield* store.rows("duty_state", { waits_for: { not: null } }), ...yield* store.rows("duty_state", { waits_for: null, passed_to: { not: null } })]
  for (const { duty, revision } of rows) {
    if (now.has(`${duty} ${revision}`)) continue
    if (yield* duties.holds({ id: duty, revision }).pipe(Effect.catch(() => Effect.succeed(true)))) continue
    yield* store.transaction((tx) => endWait(tx, { duty, revision }))
  }
})
