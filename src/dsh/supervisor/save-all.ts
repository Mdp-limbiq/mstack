import { Effect } from "effect"
import { basename } from "node:path"
import { Files } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { Dsh } from "../roles/dsh.ts"

/** What the roles wrote and did not commit, in the project itself. A reviewer's folder has nothing of its own. One that cannot be saved does not hold the others. */
export const saveAll = Effect.gen(function*() {
  const store = yield* Store
  const files = yield* Files
  const workspaces = yield* Workspaces
  const { logger } = yield* Dsh
  const rows = yield* store.rows("session", { state: { not: "ended" }, role: { not: "reviewer" } })
  yield* Effect.forEach(rows, (row) =>
    Effect.gen(function*() {
      if ((yield* files.info(row.workspace)) === undefined) return
      yield* workspaces.save(basename(row.workspace), row.workspace)
    }).pipe(Effect.catch((error) => Effect.sync(() => logger.error(`the folder of ${row.address} was not saved: ${error.message}`)))), { discard: true })
})
