import { Effect } from "effect"
import { dirname, join, relative } from "node:path"
import type { ChangedFile } from "../services/platform.ts"
import { differences } from "./folder.ts"
import type { Where } from "./folder.ts"
import { locksOf } from "./locks.ts"
import { namesOf, sameFileIn } from "./names.ts"
import type { SameFile } from "./names.ts"
import { unwatchedIn } from "./unwatched.ts"

// What a person has in the project's folder that stops a move of the base.

/** What somebody began with git and did not finish: with it git moves nothing, whatever the files are. `lock`: a git that works or was cut. */
export type Unfinished = "merge" | "cherry-pick" | "rebase" | "conflict" | "lock"

export interface InTheWay {
  /** The ones of a person, or the ones of git that say what is not finished. */
  readonly files: ReadonlyArray<string>
  /** Undefined when they are only files with changes that nobody committed. */
  readonly unfinished?: Unfinished
}

export const pathsOf = (changed: ReadonlyArray<ChangedFile>) => [...new Set(changed.flatMap(({ from, path }) => from === undefined ? [path] : [from, path]))]

/** The files that git would put where something is that it does not track, also what it ignores: that it writes over in silence. */
const covered = Effect.fnUntraced(function*(
  { files, git, project }: Where,
  folder: string,
  sameFile: SameFile,
  from: string,
  changed: ReadonlyArray<string>
) {
  const all = new Set(yield* git.listFiles(project, from))
  const tracked = namesOf(sameFile, all)
  const isFree = Effect.fnUntraced(function*(path: string) {
    const steps = path.split("/")
    for (const at of steps.keys()) {
      const one = steps.slice(0, at + 1).join("/")
      if (tracked.of(one) !== undefined) return true
      const info = yield* files.info(join(folder, one))
      if (info === undefined) return true
      if (info.kind !== "folder") return false
    }
    // A folder where a file goes. Git takes it away only when nothing is in it but files that it tracks
    return tracked.isFolder(path)
  })
  return yield* Effect.filter(changed.filter((path) => !all.has(path)), (path) => Effect.map(isFree(path), (free) => !free))
})

/** The files with changes that `git status` does not say, because it was told not to look at them. */
const unsaid = Effect.fnUntraced(function*(where: Where, folder: string, from: string, changed: ReadonlyArray<string>) {
  const { all, leftOut } = yield* unwatchedIn(where, folder, changed)
  if (all.length === leftOut.size) return []
  const different = new Set(yield* differences(where, folder, from))
  return all.filter((path) => different.has(path) && !leftOut.has(path))
})

/** The files with a conflict that nobody solved. */
const conflictsIn = ({ git }: Where, folder: string) =>
  Effect.map(git.run(folder, ["diff", "--name-only", "--diff-filter=U", "-z"]), (text) => [...new Set(text.split("\0").filter((path) => path !== ""))])

/**
 * A rebase of the branch that is not finished. Meanwhile git has the branch checked out nowhere, but at its end it moves
 * it from the commit where it was, and refuses when it is on another one: then the commits of the person are on no branch.
 */
const rebaseOf = Effect.fnUntraced(function*(where: Where, branch: string) {
  const { files, git, project } = where
  const common = (yield* git.run(project, ["rev-parse", "--path-format=absolute", "--git-common-dir"])).trimEnd()
  const others = join(common, "worktrees")
  const names = (yield* files.info(others)) === undefined ? [] : yield* files.list(others)
  for (const place of [common, ...names.map((name) => join(others, name))]) {
    for (const [folder, name] of [["rebase-merge", "head-name"], ["rebase-merge", "update-refs"], ["rebase-apply", "head-name"]] as const) {
      const text = yield* files.readIfThere(join(place, folder, name))
      if (text === undefined || !text.split("\n").includes(`refs/heads/${branch}`)) continue
      const its = place === common ? project : dirname(((yield* files.readIfThere(join(place, "gitdir"))) ?? "").trim())
      // Of a folder that is no longer there, nobody will finish it
      if ((yield* files.info(its)) === undefined) continue
      const conflicts = yield* conflictsIn(where, its)
      return { files: conflicts.length > 0 ? conflicts : [relative(project, join(place, folder))], unfinished: "rebase" } satisfies InTheWay
    }
  }
  return undefined
})

export const unfinishedIn = Effect.fnUntraced(function*(where: Where, folder: string) {
  const { files, git, project } = where
  const conflicts = yield* conflictsIn(where, folder)
  for (const [name, unfinished] of [["MERGE_HEAD", "merge"], ["CHERRY_PICK_HEAD", "cherry-pick"]] as const) {
    const path = (yield* git.run(folder, ["rev-parse", "--path-format=absolute", "--git-path", name])).trimEnd()
    if ((yield* files.info(path)) !== undefined) {
      return { files: conflicts.length > 0 ? conflicts : [relative(project, path)], unfinished } satisfies InTheWay
    }
  }
  return conflicts.length > 0 ? { files: conflicts, unfinished: "conflict" } satisfies InTheWay : undefined
})

/**
 * What stops the move of the base from one commit to the other, or undefined. Git asks almost the same before it moves,
 * but it says it with an error, and it writes over a file that it ignores and over one that a person deleted.
 */
export const inTheWay = Effect.fnUntraced(function*(where: Where, branch: string, from: string, to: string) {
  const { git, project } = where
  const folder = yield* git.checkedOutAt(project, branch)
  const unfinished = folder === undefined ? yield* rebaseOf(where, branch) : yield* unfinishedIn(where, folder)
  if (unfinished !== undefined) return unfinished
  const changed = pathsOf(yield* git.changedFiles(project, from, to))
  const locks = (yield* locksOf(where, { folder, branch, from, to, base: from, changed })).filter(({ whose }) => whose === "theirs")
  if (locks.length > 0) return { files: locks.map(({ path }) => relative(project, path)), unfinished: "lock" } satisfies InTheWay
  if (folder === undefined) return undefined
  const sameFile = yield* sameFileIn(where, folder)
  const names = namesOf(sameFile, changed)
  const dirty = [...new Set([
    ...(yield* git.dirtyFiles(folder)).filter((path) => names.of(path) !== undefined),
    ...(yield* unsaid(where, folder, from, changed))
  ])]
  const said = namesOf(sameFile, dirty)
  const files = [...dirty, ...(yield* covered(where, folder, sameFile, from, changed)).filter((path) => said.of(path) === undefined)].sort()
  return files.length === 0 ? undefined : { files } satisfies InTheWay
})
