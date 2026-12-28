import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { basename, dirname, join } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import type { Commit } from "../schema/ids.ts"
import { Files, Git } from "../services/platform.ts"
import { Checks } from "../services/tree.ts"
import { copyPrepared } from "../tree/prepared.ts"
import { makingPrefix } from "./names.ts"

interface At {
  readonly commit: Commit
  readonly branch?: string
}

/** Under another name until `use` has moved it, so that a cut leaves nothing that looks whole. */
const making = Effect.fnUntraced(function*<E, R>(project: string, folder: string, { branch, commit }: At, use: (clone: string) => Effect.Effect<void, E, R>) {
  const files = yield* Files
  const git = yield* Git
  const clone = join(dirname(folder), `${makingPrefix}${basename(folder)}-${randomUUID().slice(0, 8)}`)
  yield* files.makeFolder(dirname(folder), 0o700)
  yield* Effect.gen(function*() {
    yield* git.cloneLocal(project, clone)
    yield* git.checkout(clone, commit, branch === undefined ? {} : { newBranch: branch })
    yield* use(clone)
  }).pipe(Effect.ensuring(Effect.ignore(files.remove(clone))))
})

/** For a clone that lost its `.git`. The files stay as they are, so what they have over that commit is not committed. */
export const giveGit = (project: string, folder: string, at: At) =>
  making(project, folder, at, (clone) => Effect.flatMap(Files, (files) => files.rename(join(clone, ".git"), join(folder, ".git"))))

/**
 * A clone of the project at a commit. It is made under another name and moved at the end, so a folder that is there is
 * whole. It shares no file with the project: a role could spoil one from its own folder.
 */
export const cloneAt = Effect.fnUntraced(function*(project: string, folder: string, at: At) {
  const files = yield* Files
  if ((yield* files.info(folder)) !== undefined) {
    if ((yield* files.info(join(folder, ".git"))) !== undefined) return folder
    return yield* new Unavailable({ needs: folder, says: "it is there and is not a clone. Look at what it has, and take it away" })
  }
  yield* making(project, folder, at, (clone) =>
    Effect.gen(function*() {
      const prepared = yield* (yield* Checks).prepared(at.commit)
      if (prepared !== undefined) yield* copyPrepared(files, prepared, clone)
      yield* files.rename(clone, folder)
    }))
  return folder
})
