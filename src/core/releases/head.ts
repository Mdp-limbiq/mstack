import { Effect } from "effect"
import { signedIn } from "../infrastructure/git-host.ts"
import { Unavailable } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import { Tree } from "../services/tree.ts"
import { whereNow } from "../tree/folder.ts"
import { elsewhereOf } from "../tree/follow.ts"

/**
 * The head that would go out now. The other side takes it by itself from the host of the repository, so where there is one it is
 * the one of the host, asked now: the base of this computer may be ahead of it, or behind.
 */
export const headNow = Effect.gen(function*() {
  const where = yield* whereNow
  const { git, project } = where
  const elsewhere = yield* elsewhereOf(where)
  if (elsewhere === undefined) return yield* (yield* Tree).base
  const { ref, remote, seen } = elsewhere
  yield* signedIn(project, remote, (env) => git.fetch(project, remote, [`+${ref}:${seen}`], env))
  const head = yield* git.resolve(project, seen)
  return head === undefined ? yield* new Unavailable({ needs: remote, says: "the reviewed base is not there yet, so there is nothing to release" }) : Commit.make(head)
})
