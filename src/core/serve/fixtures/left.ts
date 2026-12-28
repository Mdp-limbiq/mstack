import { Effect } from "effect"
import { join } from "node:path"
import { Processes } from "../../services/platform.ts"
import type { FoundProcess } from "../../services/platform.ts"
import { Store } from "../../services/store.ts"

/**
 * The products of a project that still run, whoever started them. A Mac hides the environment of `sh` and `sleep`, so the
 * marker does not find them: the pid of each row does, also after the row says that it ended, and one that has nobody above
 * it is found by its folder.
 */
export const productsLeft = Effect.fnUntraced(function*(project: string) {
  const processes = yield* Processes
  const rows = yield* (yield* Store).rows("process", { purpose: "serve" })
  const known = yield* Effect.forEach(rows, ({ pid, pid_started_at }) =>
    pid === null ? Effect.undefined : Effect.map(processes.identify(pid), (one) => one?.startedAt === pid_started_at ? one : undefined))
  const marked = (yield* processes.withMarker("MSTACK_SESSION"))
    .filter(({ value }) => value.includes(":serve:") && value.endsWith(`:${encodeURIComponent(project)}`))
  const alone = yield* processes.orphansIn(join(project, ".mstack", "workspaces"))
  const all = [...known, ...marked, ...alone].filter((one): one is FoundProcess => one !== undefined)
  return [...new Map(all.map((one) => [one.pid, one])).values()]
})

/** For the end of a test, also of one that failed. */
export const endProducts = Effect.fnUntraced(function*(project: string) {
  const processes = yield* Processes
  yield* Effect.forEach(yield* productsLeft(project), (one) => processes.endGroup(one, 0), { discard: true })
})
