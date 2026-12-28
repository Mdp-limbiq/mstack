import { Effect } from "effect"
import { Git } from "../core/services/platform.ts"
import type { CommitIdentity, TreeEdit } from "../core/services/platform.ts"

// What takes several calls of `Git`. They only use the service, so they work with any implementation of it.

/** What the key of a check is made of. A path that ends with `/` is a folder, and one that is not there changes nothing. */
export const treeWithout = (repo: string, commit: string, paths: ReadonlyArray<string>) =>
  Effect.flatMap(Git, (git) =>
    paths.length === 0
      ? git.treeOf(repo, commit)
      : git.editTree(repo, commit, paths.map((path) => ({ path, content: null }))))

/** A branch with a history of its own, as `mstack/records`. Undefined when there is one with that name. */
export const createOrphanBranch = Effect.fnUntraced(function*(repo: string, branch: string, first: {
  readonly files: ReadonlyArray<TreeEdit>
  readonly message: string
  readonly author: CommitIdentity
}) {
  const git = yield* Git
  const tree = yield* git.editTree(repo, null, first.files)
  const commit = yield* git.commitTree(repo, { tree, parents: [], message: first.message, author: first.author })
  return (yield* git.updateRef(repo, `refs/heads/${branch}`, commit, null)) ? commit : undefined
})

/** Checks a branch out in a folder of its own, and gives that folder. If it is checked out already, it gives where. */
export const addWorktree = Effect.fnUntraced(function*(repo: string, branch: string, folder: string) {
  const git = yield* Git
  const there = yield* git.checkedOutAt(repo, branch)
  if (there !== undefined) return there
  // `--force` is for the entry of a folder that somebody deleted by hand.
  yield* git.run(repo, ["worktree", "add", "--quiet", "--force", folder, branch])
  return (yield* git.checkedOutAt(repo, branch)) ?? folder
})

/**
 * The arguments of `git` that write commits in a file. In a folder that a role can write they run inside dsh's sandbox,
 * so whoever does that needs the arguments and not the run. `without` leaves out what the other side has.
 */
export const bundleArguments = (file: string, refs: ReadonlyArray<string>, without: ReadonlyArray<string> = []) => [
  "bundle",
  "create",
  "--quiet",
  file,
  ...refs,
  ...without.map((ref) => `^${ref}`)
]

/** Only where no role can write. */
export const createBundle = (
  repo: string,
  file: string,
  refs: ReadonlyArray<string>,
  without?: ReadonlyArray<string>
) => Effect.flatMap(Git, (git) => Effect.asVoid(git.run(repo, bundleArguments(file, refs, without))))
