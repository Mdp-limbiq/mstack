import { Effect } from "effect"
import { join } from "node:path"
import type { Uuid } from "../schema/ids.ts"
import { Processes } from "../services/platform.ts"
import type { ProcessId } from "../services/platform.ts"
import { Store } from "../services/store.ts"
import type { Where } from "./folder.ts"
import { workspacesOf } from "./run-folder.ts"

/** The mark of all that it starts. Not the one of a session: with that one, the programs of mstack would refuse it. */
const runVariable = "MSTACK_MERGE"
const markOf = ({ project }: Where, run: Uuid) => `${run}:${encodeURIComponent(project)}`

const folderOf = ({ project }: Where, run: Uuid) => join(workspacesOf(project), `merge-${run.slice(0, 8)}`)

/** One that is asked to end may be in the middle of saying so to a remote. */
const endAfter = "30 seconds"

/** Ends what a run started, also what went to a group of its own, and takes its folder away. Again, it does nothing. */
export const clear = Effect.fnUntraced(function*(where: Where, run: Uuid) {
  const { files, git, project } = where
  const processes = yield* Processes
  const store = yield* Store
  const row = yield* store.row("process", { id: run, state: { not: "ended" } })
  if (row !== undefined && row.pid !== null && row.pid_started_at !== null) {
    yield* processes.endGroup({ pid: row.pid, startedAt: row.pid_started_at }, endAfter)
  }
  const folder = folderOf(where, run)
  const left: ReadonlyArray<ProcessId> = [...yield* processes.withMarker(runVariable, markOf(where, run)), ...yield* processes.orphansIn(folder)]
  yield* Effect.forEach(left, (one) => processes.endGroup(one, endAfter), { discard: true })
  if (row !== undefined) yield* store.transaction((tx) => tx.update("process", { id: run }, { state: "ended" }))
  yield* files.remove(folder)
  // Twice: one that was cut while it was made is locked
  yield* git.run(project, ["worktree", "remove", "--force", "--force", folder]).pipe(Effect.catchTag("GitRefused", () => Effect.void))
})
