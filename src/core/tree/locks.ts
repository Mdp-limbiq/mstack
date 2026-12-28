import { Clock, Effect } from "effect"
import { basename } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import type { Where } from "./folder.ts"

// The locks of git that stop a move of the base. A git that is killed leaves the ones that it had, and nobody else
// takes them away.

/** After this long nobody who is working still has a lock like the ones of a move of the base. */
const lockIsOldAfter = 60_000

/** A move of the base: what it touches, and where. */
export interface Move {
  /** Where the base is checked out, or undefined. */
  readonly folder: string | undefined
  readonly branch: string
  readonly from: string
  readonly to: string
  /** The base of now. */
  readonly base: string
  readonly changed: ReadonlyArray<string>
}

export interface Lock {
  readonly path: string
  readonly isOfIndex: boolean
  /** Git writes the next index once all the files are written. */
  readonly isEmpty: boolean
  /** `new`: whoever has it may be working. `ours`: a move that was cut left it. `theirs`: it is of another git, that works or was cut. */
  readonly whose: "new" | "ours" | "theirs"
}

/** The paths where an index is not as a commit. The one of the folder when nobody says. */
export const stagedAgainst = ({ git }: Where, folder: string, commit: string, index?: string) =>
  Effect.map(
    git.run(folder, ["diff-index", "--cached", "--name-only", "-z", "--ignore-submodules=none", commit, "--"], index === undefined ? {} : { env: { GIT_INDEX_FILE: index } }),
    (text) => new Set(text.split("\0").filter((path) => path !== ""))
  )

const entriesOf = ({ git }: Where, folder: string, index?: string) =>
  Effect.map(git.run(folder, ["ls-files", "--stage", "-z"], index === undefined ? {} : { env: { GIT_INDEX_FILE: index } }), (text) => {
    const entries = new Map<string, string>()
    for (const line of text.split("\0")) {
      const at = line.indexOf("\t")
      const path = line.slice(at + 1)
      if (at > 0) entries.set(path, `${entries.get(path) ?? ""}${line.slice(0, at)};`)
    }
    return entries
  })

/** Whether the next index that the lock holds is one that a move writes: as the one of now, except in what the move changes. */
const isIndexOfMove = Effect.fnUntraced(function*(where: Where, folder: string, lock: string, { base, changed, to }: Move) {
  const [now, next] = [yield* entriesOf(where, folder), yield* entriesOf(where, folder, lock)]
  const different = [...new Set([...now.keys(), ...next.keys()])].filter((path) => now.get(path) !== next.get(path))
  if (different.length === 0) return true
  const [notOld, notNew] = [yield* stagedAgainst(where, folder, base, lock), yield* stagedAgainst(where, folder, to, lock)]
  return different.every((path) => changed.includes(path) && !(notOld.has(path) && notNew.has(path)))
})

export const locksOf = Effect.fnUntraced(function*(where: Where, move: Move) {
  const { files, git, project } = where
  const { base, branch, folder, from, to } = move
  const names = [...(folder === undefined ? [] : ["index.lock", "HEAD.lock", "ORIG_HEAD.lock"]), `refs/heads/${branch}.lock`, "COMMIT_EDITMSG"]
  const paths = (yield* git.run(folder ?? project, ["rev-parse", "--path-format=absolute", ...names.flatMap((name) => ["--git-path", name])])).trimEnd().split("\n")
  const message = yield* files.info(paths.pop()!)
  const now = yield* Clock.currentTimeMillis
  const found = yield* Effect.forEach(paths, Effect.fnUntraced(function*(path) {
    const info = yield* files.info(path)
    if (info === undefined) return []
    const isOfIndex = basename(path) === "index.lock"
    const lock = (whose: Lock["whose"]): ReadonlyArray<Lock> => [{ path, isOfIndex, isEmpty: info.size === 0, whose }]
    if (now - Date.parse(info.modifiedAt) < lockIsOldAfter) return lock("new")
    if (!isOfIndex) {
      // Git writes there where the name goes, or nothing
      const says = ((yield* files.readIfThere(path)) ?? "").trim()
      return lock(says === "" || [from, to, base].includes(says) ? "ours" : "theirs")
    }
    // `git commit` keeps the lock while its editor is open, and writes this file after taking it
    if (message !== undefined && message.modifiedAt >= info.modifiedAt) return lock("theirs")
    const isOurs = info.size === 0 || (yield* isIndexOfMove(where, folder!, path, move).pipe(
      // It was cut while it wrote it
      Effect.catchTag("GitRefused", () => Effect.succeed(true))
    ))
    return lock(isOurs ? "ours" : "theirs")
  }))
  return found.flat()
})

export const isLocked = ({ path }: Lock) =>
  new Unavailable({ needs: path, says: "git has it locked. If no git is running there, remove that file" })
