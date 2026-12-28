import { Effect } from "effect"
import { Duties } from "../../core/services/duties.ts"
import { Store } from "../../core/services/store.ts"
import type { ProjectTables, Reads } from "../../core/services/store.ts"
import { messageOf, saidBy } from "./task.ts"
import type { Task } from "./task.ts"

/** Where the message of an attempt is. `undone`: it was given, its turn ended, and it is still owed. */
export type Said = "no" | "on its way" | "undone"

const written = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, task: Task) {
  const ids = yield* saidBy(reads, task)
  return (yield* reads.rows("outbox", { message: { in: ids }, address: task.who })).map(({ message }) => message)
})

export const saidOf = Effect.fnUntraced(function*(task: Task) {
  const store = yield* Store
  const ids = yield* written(store, task)
  if (ids.length === 0) return "no" satisfies Said as Said
  const arrived = yield* store.rows("inbox", { address: task.who, message: { in: ids } })
  return arrived.some(({ state }) => state === "done") ? "undone" as Said : "on its way" as Said
})

/** A message is for speed and a duty for safety: when the one that announces a duty was lost, the duty has its own. */
export const say = Effect.fnUntraced(function*(task: Task) {
  const store = yield* Store
  const { duty } = task
  // A program is halfway: it writes the record first and then the message, or the message is of its recovery
  if ((yield* store.row("intent", { subject: duty.subject, done_at: null })) !== undefined) return
  const message = yield* messageOf(task)
  // What is owed was read once for the whole pass, and a pass opens sessions: this one may be over
  if (!(yield* (yield* Duties).holds(duty))) return
  // Again inside: whoever wrote the duty may be writing its message now
  yield* store.transaction((tx) => Effect.flatMap(written(tx, task), (ids) => ids.length > 0 ? Effect.void : Effect.asVoid(tx.send(message))))
})
