import { Clock, Effect } from "effect"
import type { SessionRow } from "../../core/schema/tables/index.ts"
import { Sessions } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { settings } from "../../core/settings.ts"
import { endConversation } from "./session-of.ts"
import { isDone } from "./over.ts"
import type { Task } from "./task.ts"

/** One that dsh does not close stays as it was, and is asked again in the next pass. It does not hold the others. */
const orLater = <E extends { readonly message: string }, R>({ address }: SessionRow, work: Effect.Effect<unknown, E, R>) =>
  work.pipe(Effect.catch((error) => Effect.flatMap(Dsh, ({ logger }) => Effect.sync(() => logger.error(`the session of ${address} is not closed yet: ${error.message}`)))))

export const closeEnded = Effect.gen(function*() {
  const store = yield* Store
  const sessions = yield* Sessions
  for (const row of yield* store.rows("session", { state: "idle" })) {
    if ((yield* sessions.look(row.id))?.idle === false || !(yield* isDone(store, row))) continue
    yield* orLater(row, endConversation(row, "it did what it was for"))
  }
})

/** How long one that has nothing to do stays in memory. dsh keeps its log, and it comes back with its conversation. */
export const closeIdle = Effect.fnUntraced(function*(tasks: ReadonlyArray<Task>) {
  const store = yield* Store
  const sessions = yield* Sessions
  const mostIdle = (yield* settings).kept.idle_minutes * 60_000
  const now = yield* Clock.currentTimeMillis
  for (const row of yield* store.rows("session", { state: "idle" })) {
    const { address, id } = row
    const its = yield* sessions.look(id)
    if (its === undefined || !its.idle || now - Date.parse(its.last_event_at) < mostIdle) continue
    if (tasks.some(({ who }) => who === address) || (yield* store.row("inbox", { address, state: "waiting" })) !== undefined) continue
    yield* orLater(row, sessions.close(id))
  }
})
