import { Effect } from "effect"
import { Files, Git } from "../services/platform.ts"
import { recordsBranch, recordsFolder } from "./places.ts"

/**
 * Brings `.mstack/records` to the last commit. That folder is only for a person to read, so what goes wrong here changes
 * nothing of the write. A file that somebody edited by hand stays as it is, and is said.
 */
export const bringCheckout = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  const folder = recordsFolder(project)
  if ((yield* (yield* Files).info(folder)) === undefined) return yield* git.addWorktree(project, recordsBranch, folder)
  // Without it a file that only has another date would look like one that was edited
  yield* git.run(folder, ["update-index", "-q", "--refresh"]).pipe(Effect.catchTag("GitRefused", () => Effect.void))
  // Its index may be some commits behind, when who wrote them was killed. From one tree, git changes only what is different
  yield* git.run(folder, ["read-tree", "-m", "-u", "HEAD"])
}, (work, project) =>
  Effect.catch(work, (error) =>
    Effect.logWarning(`${recordsFolder(project)} is not up to date, and the branch is: ${error.message}`)))
