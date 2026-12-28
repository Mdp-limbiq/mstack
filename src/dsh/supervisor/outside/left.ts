import { Effect } from "effect"
import { join } from "node:path"
import { readSessionMark, sessionVariable } from "../../../core/program/caller.ts"
import { Processes } from "../../../core/services/platform.ts"
import type { ProcessId } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import { endBoards } from "../board-left.ts"

const hostVariable = "MSTACK_HOST"
/** In the environment of dsh, with the project that it is of. With no space in it, as `boardMark`. */
export const hostMark = (project: string) => ({ [hostVariable]: encodeURIComponent(project) })

/**
 * Ends what an earlier dsh left: step 2 of the recovery in 02-state.md. A pid with another start time is somebody else's,
 * and `endGroup` leaves it alone. Gives how many there were.
 */
export const endLeft = Effect.fnUntraced(function*(project: string) {
  const store = yield* Store
  const processes = yield* Processes
  const end = (one: ProcessId) => Effect.map(processes.endGroup(one), (did) => did ? 1 : 0)
  let ended = 0

  // dsh goes first: it would start again what is ended before it
  const host = yield* store.row("service", { name: "dsh" })
  if (host?.pid != null && host.pid_started_at !== null) ended += yield* end({ pid: host.pid, startedAt: host.pid_started_at })
  // `supervise` may be killed after it started one and before that one wrote its row, and two of them would open the same sessions
  for (const one of yield* processes.withMarker(hostVariable, encodeURIComponent(project))) if (one.pid !== process.pid) ended += yield* end(one)
  for (const { id, pid, pid_started_at } of yield* store.rows("process", { state: "running" })) {
    if (pid !== null && pid_started_at !== null) ended += yield* end({ pid, startedAt: pid_started_at })
    yield* store.transaction((tx) => tx.update("process", { id }, { state: "ended" }))
  }

  ended += yield* endBoards(project)
  const marked = (yield* processes.withMarker(sessionVariable)).filter(({ value }) => readSessionMark(value)?.project === project)
  const orphans = yield* processes.orphansIn(join(project, ".mstack", "workspaces"))
  for (const one of [...marked, ...orphans]) if (one.pid !== process.pid) ended += yield* end(one)
  return ended
})
