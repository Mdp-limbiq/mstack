import { Effect } from "effect"
import { join } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import type { Commit } from "../schema/ids.ts"
import type { FileInfo } from "../services/platform.ts"
import { differences } from "./folder.ts"
import type { Where } from "./folder.ts"
import { pathsOf, unfinishedIn } from "./in-the-way.ts"
import { isLocked, locksOf, stagedAgainst } from "./locks.ts"
import type { Lock } from "./locks.ts"
import { namesOf, sameFileIn } from "./names.ts"
import type { Names } from "./names.ts"
import { baseNow, publish, restoreFiles } from "./publish.ts"
import { forgetTaken, takenBy } from "./taken-away.ts"
import { unwatchedIn } from "./unwatched.ts"

// The end of a move of the base that was cut. Git writes the files, then the index and then the branch, and it can be
// killed between any two of them.

/**
 * `cut`: not there, or the beginning of the new one. Git leaves a file like that when it is killed, and a person can too.
 * `left-out`: not there, because the checkout is sparse. `taken`: not there, because the move itself took it away.
 */
type State = "old" | "new" | "cut" | "other" | "left-out" | "taken"

interface FileNow {
  readonly path: string
  readonly inFolder: State
  readonly inIndex: "old" | "new" | "other"
  /** The base of now has it. */
  readonly isOfBase: boolean
  /** What goes in has it, also when it is under a name that is the same file here. */
  readonly stays: boolean
  /** What goes in has it under another name, which has the same `inFolder`. */
  readonly isOldName: boolean
  /** Only its name changes, and what is there is as both: nothing says which of the two names it has in the folder. */
  readonly isEither: boolean
}

interface Side {
  readonly has: Names
  readonly differs: ReadonlySet<string>
  readonly staged: ReadonlySet<string>
}

/** How each file that the move changes is in the folder and in its index, against the base of now and what was going in. */
const statesOf = Effect.fnUntraced(function*(
  where: Where,
  folder: string,
  base: Commit,
  to: Commit,
  changed: ReadonlyArray<string>,
  taken: ReadonlySet<string>
) {
  const { files, git, project } = where
  const sameFile = yield* sameFileIn(where, folder)
  const sideOf = Effect.fnUntraced(function*(commit: Commit) {
    return {
      has: namesOf(sameFile, yield* git.listFiles(project, commit)),
      differs: new Set(yield* differences(where, folder, commit)),
      staged: yield* stagedAgainst(where, folder, commit)
    } satisfies Side
  })
  const [before, after] = [yield* sideOf(base), yield* sideOf(to)]

  /** Whether a folder has nothing but what is of one of the two. */
  const hasOnlyTheirs = (path: string): Effect.Effect<boolean, Effect.Error<ReturnType<typeof files.info>>> =>
    Effect.gen(function*() {
      for (const name of yield* files.list(join(folder, path))) {
        const one = `${path}/${name}`
        const isTheirs = before.has.of(one) !== undefined || after.has.of(one) !== undefined
        if (!isTheirs && !((yield* files.info(join(folder, one)))?.kind === "folder" && (yield* hasOnlyTheirs(one)))) return false
      }
      return true
    })
  const isAs = Effect.fnUntraced(function*({ differs, has }: Side, path: string, info: FileInfo | undefined) {
    const its = has.of(path)
    if (its !== undefined) return !differs.has(its)
    if (info === undefined) return true
    // On this side it is a folder, and on the other one a file
    return info.kind === "folder" && has.isFolder(path) && (yield* hasOnlyTheirs(path))
  })
  const isCut = Effect.fnUntraced(function*(path: string, info: FileInfo | undefined) {
    if (info === undefined) return true
    const whole = info.kind === "file" && after.has.of(path) === path ? yield* git.readFileBytes(project, to, path) : undefined
    return whole !== undefined && Buffer.from(whole).subarray(0, info.size).equals(Buffer.from(yield* files.readBytes(join(folder, path))))
  })
  const { leftOut } = yield* unwatchedIn(where, folder, changed)
  const inFolderOf = Effect.fnUntraced(function*(path: string, file: string) {
    if (leftOut.has(path)) return "left-out"
    const info = yield* files.info(join(folder, file))
    if (info === undefined && taken.has(before.has.of(path) ?? path)) return "taken"
    if (yield* isAs(before, file, info)) return "old"
    // Of a repository inside this one git says no difference, and what is in it may be of a person
    const isTheirs = info?.kind === "folder" && after.has.of(file) !== undefined && !(yield* hasOnlyTheirs(file))
    if (!isTheirs && (yield* isAs(after, file, info))) return "new"
    return (yield* isCut(file, info)) ? "cut" : "other"
  })
  return yield* Effect.forEach(changed, Effect.fnUntraced(function*(path) {
    const inNext = after.has.of(path)
    const file = inNext ?? path
    const inFolder = yield* inFolderOf(path, file)
    const inBase = before.has.of(path)
    return {
      path,
      inFolder,
      isEither: inFolder === "old" && inBase !== undefined && inNext !== undefined && inBase !== inNext && !after.differs.has(inNext),
      inIndex: !before.staged.has(path) ? "old" : !after.staged.has(path) ? "new" : "other",
      isOfBase: before.has.of(path) === path,
      stays: inNext !== undefined,
      isOldName: file !== path
    } satisfies FileNow
  }))
})

/**
 * Whether the file that is cut is where a git that was killed would leave one. Git takes away what goes, and then writes
 * the files one at a time in the order of their names: before that one all are new, and after it all are old.
 */
const isWhereGitWas = (states: ReadonlyArray<FileNow>) => {
  const inOrder = states.filter(({ inFolder, isOldName }) => !isOldName && inFolder !== "left-out").sort((a, b) => Buffer.compare(Buffer.from(a.path), Buffer.from(b.path)))
  const at = inOrder.findIndex(({ inFolder }) => inFolder === "cut")
  return at >= 0 && states.every(({ inIndex }) => inIndex === "old") &&
    inOrder.every(({ inFolder, isEither, stays }, index) => index === at || isEither || (inFolder === "taken" ? "old" : inFolder) === (stays && index > at ? "old" : "new"))
}

/** Puts the folder and its index as the base of now has them, only in what git had written there. */
const putBack = Effect.fnUntraced(function*(where: Where, folder: string, base: Commit, states: ReadonlyArray<FileNow>) {
  const { files, git } = where
  const restore = (into: "--staged" | "--worktree", all: ReadonlyArray<FileNow>) => restoreFiles(where, folder, base, into, all.map(({ path }) => path))
  const staged = states.filter(({ inIndex }) => inIndex !== "old")
  const written = states.filter(({ inFolder, isEither }) => isEither || (inFolder !== "old" && inFolder !== "left-out"))
  yield* Effect.forEach(written.filter(({ isOfBase }) => !isOfBase), ({ path }) => files.remove(join(folder, path)), { discard: true })
  // Apart, because where a file takes the place of a folder git no longer finds what was in it
  yield* restore("--staged", staged.filter(({ isOfBase }) => !isOfBase))
  yield* restore("--staged", staged.filter(({ isOfBase }) => isOfBase))
  // Git forgets that it leaves them out, and would take them for deleted
  const leftOut = staged.filter(({ inFolder, isOfBase }) => isOfBase && inFolder === "left-out")
  if (leftOut.length > 0) {
    yield* git.run(folder, ["update-index", "--skip-worktree", "-z", "--stdin"], { stdin: leftOut.map(({ path }) => `${path}\0`).join("") })
  }
  yield* restore("--worktree", written.filter(({ isOfBase }) => isOfBase))
})

/**
 * Finishes a `publish` that was cut. What git had already written in the folder goes back to what the base has first: only
 * what is exactly the new one, and the one file that git was writing. If git had not begun, what is there is of a person.
 */
export const finishPublish = Effect.fnUntraced(function*(where: Where, branch: string, from: Commit, to: Commit, beforeAdvance?: Parameters<typeof publish>[4]) {
  const { files, git, project } = where
  const base = yield* baseNow(where, branch)
  const folder = yield* git.checkedOutAt(project, branch)
  const changed = pathsOf(yield* git.changedFiles(project, from, to))
  const isIn = yield* git.isAncestor(project, to, base)
  if (!isIn && beforeAdvance !== undefined) yield* beforeAdvance
  // Once the base moved, the index was already written: a lock of it is of somebody else
  const locks = (yield* locksOf(where, { folder, branch, from, to, base, changed })).filter(({ isOfIndex }) => !(isIn && isOfIndex))
  const fresh = locks.find(({ whose }) => whose === "new")
  if (fresh !== undefined) return yield* isLocked(fresh)
  const ours = locks.filter(({ whose }) => whose === "ours")
  const unlock = Effect.forEach(ours, ({ path }: Lock) => files.remove(path), { discard: true })
  if (isIn || folder === undefined) {
    yield* unlock
    if (isIn) yield* forgetTaken(where)
    return isIn ? { _tag: "Moved" } as const : yield* publish(where, branch, from, to, beforeAdvance)
  }

  const states = yield* statesOf(where, folder, base, to, changed, yield* takenBy(where, from, to))
  // While it writes files, git has a lock of the index with nothing in it. Without one, or when more is not as git leaves
  // it, what is not there or is shorter is of a person
  const isCutByGit = ours.some(({ isEmpty, isOfIndex }) => isOfIndex && isEmpty) && isWhereGitWas(states)
  const isOther = ({ inFolder, inIndex, isOldName }: FileNow) =>
    inIndex === "other" || (!isOldName && (inFolder === "other" || (inFolder === "cut" && !isCutByGit)))
  const others = states.filter(isOther).map(({ path }) => path)
  const begun = isCutByGit || states.some(({ inFolder, inIndex }) => inFolder === "new" || inIndex === "new")
  // What is new may have come with what a person began, as when they merge the same change
  const unfinished = begun ? yield* unfinishedIn(where, folder) : undefined
  if (unfinished !== undefined) {
    return yield* new Unavailable({ needs: folder, says: `somebody began something with git there and did not finish it: ${unfinished.files.join(", ")}` })
  }
  if (begun && others.length > 0) {
    // Whoever repairs it needs git there
    yield* unlock
    return { _tag: "Halfway", files: others } as const
  }
  const theirs = locks.find(({ whose }) => whose === "theirs")
  if (begun && theirs !== undefined) return yield* isLocked(theirs)
  yield* unlock
  if (begun) yield* putBack(where, folder, base, states)
  else yield* restoreFiles(where, folder, base, "--worktree", states.flatMap(({ inFolder, isOfBase, path }) => inFolder === "taken" && isOfBase ? [path] : []))
  yield* forgetTaken(where)
  return yield* publish(where, branch, from, to, beforeAdvance)
})
