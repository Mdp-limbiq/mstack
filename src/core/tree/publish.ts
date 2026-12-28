import { Effect } from "effect"
import { join } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import type { FileFailed, GitError } from "../services/platform.ts"
import type { Published, TreeError } from "../services/tree.ts"
import { differences } from "./folder.ts"
import type { Where } from "./folder.ts"
import { inTheWay, pathsOf } from "./in-the-way.ts"
import { isLocked, locksOf } from "./locks.ts"
import { namesOf, sameFileIn } from "./names.ts"
import { forgetTaken, noteTaken } from "./taken-away.ts"

// The only code that moves the base. It moves it from the commit that is expected, or not at all.

/** The branch, and where it is now. */
export const baseNow = Effect.fnUntraced(function*({ git, project }: Where, branch: string) {
  const commit = yield* git.resolve(project, `refs/heads/${branch}`)
  if (commit === undefined) return yield* new Unavailable({ needs: project, says: `there is no branch \`${branch}\`, the base of mstack.yaml` })
  return Commit.make(commit)
})

/**
 * Takes away the locks that nobody has any more, and fails when somebody may have one. Before the intent is written: while
 * one is open, a lock like that says that it was our git that was cut.
 */
export const freeOfLocks = Effect.fnUntraced(function*(where: Where, branch: string, from: Commit, to: Commit) {
  const { files, git, project } = where
  const folder = yield* git.checkedOutAt(project, branch)
  const changed = pathsOf(yield* git.changedFiles(project, from, to))
  const locks = yield* locksOf(where, { folder, branch, from, to, base: from, changed })
  const taken = locks.find(({ whose }) => whose !== "ours")
  if (taken !== undefined) return yield* isLocked(taken)
  yield* Effect.forEach(locks, ({ path }) => files.remove(path), { discard: true })
})

/** Those files of the folder or of its index, as a commit has them, also the ones that git was told not to look at. */
export const restoreFiles = ({ git }: Where, folder: string, commit: Commit, into: "--staged" | "--worktree", paths: ReadonlyArray<string>) =>
  paths.length === 0 ? Effect.void : Effect.asVoid(
    git.run(folder, ["restore", "--quiet", "--ignore-skip-worktree-bits", `--source=${commit}`, into, "--pathspec-from-file=-", "--pathspec-file-nul"], {
      stdin: paths.map((path) => `${path}\0`).join("")
    })
  )

/**
 * Git goes forward in the folder. It also refuses for files that nobody changed, and those go away first: when a name
 * changes only in the capital of a letter such as `ñ`, it takes the old file for one that it does not track; and of a file
 * that it was told not to look at, it compares the date and not what is in it.
 */
const goForward = Effect.fnUntraced(function*(where: Where, folder: string, from: Commit, to: Commit) {
  const { files, git, project } = where
  const published = yield* git.fastForward(folder, to)
  if (published._tag !== "InTheWay") return published
  const changed = new Set(pathsOf(yield* git.changedFiles(project, from, to)))
  const names = namesOf(yield* sameFileIn(where, folder), (yield* git.listFiles(project, from)).filter((path) => changed.has(path)))
  const old = published.files.flatMap((path) => names.of(path) ?? [])
  // By what is in them, and not by `git status`: it says nothing of the ones that it was told not to look at
  const different = new Set(yield* differences(where, folder, from))
  if (old.length < published.files.length || old.some((path) => different.has(path))) return published
  // A repository inside this one: git says no difference of it
  for (const path of old) if ((yield* files.info(join(folder, path)))?.kind === "folder") return published
  const restore = Effect.andThen(restoreFiles(where, folder, from, "--worktree", old), forgetTaken(where))
  yield* noteTaken(where, { from, to, paths: old })
  yield* Effect.forEach(old, (path) => files.remove(join(folder, path)), { discard: true })
  return yield* git.fastForward(folder, to).pipe(
    Effect.tap((again) => again._tag === "Moved" ? forgetTaken(where) : restore),
    Effect.tapError(() => Effect.ignore(restore))
  )
}, Effect.uninterruptible)

export const publish = Effect.fnUntraced(function*(where: Where, branch: string, from: Commit, to: Commit, beforeAdvance: Effect.Effect<void, TreeError> = Effect.void) {
  const { git, project } = where
  const base = yield* baseNow(where, branch)
  // Git would go forward to `to` also from an older commit than the one that is expected
  if (base !== from) return { _tag: "BaseMoved", base } satisfies Published
  const stop = yield* inTheWay(where, branch, from, to)
  if (stop !== undefined) return { _tag: "InTheWay", files: stop.files } satisfies Published
  const folder = yield* git.checkedOutAt(project, branch)
  yield* beforeAdvance
  const moving: Effect.Effect<Published, GitError | FileFailed> = folder === undefined
    ? Effect.map(git.updateRef(project, `refs/heads/${branch}`, to, from), (moved) => moved ? { _tag: "Moved" } : { _tag: "BaseMoved", base: from })
    : goForward(where, folder, from, to)
  const published = yield* moving.pipe(
    Effect.catchTag("GitRefused", Effect.fnUntraced(function*(refused) {
      if ((yield* baseNow(where, branch)) !== from) return { _tag: "BaseMoved", base: from } satisfies Published
      const changed = pathsOf(yield* git.changedFiles(project, from, to))
      const [lock] = yield* locksOf(where, { folder, branch, from, to, base: from, changed })
      return yield* lock === undefined ? refused : isLocked(lock)
    }))
  )
  return published._tag === "BaseMoved" ? { ...published, base: yield* baseNow(where, branch) } satisfies Published : published
})
