import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { Unavailable } from "../schema/errors.ts"
import { Commit } from "../schema/ids.ts"
import { Git } from "../services/platform.ts"
import type { GitError } from "../services/platform.ts"
import { recordsBranch, recordsRef, takeFromRemote } from "./places.ts"

/** The files of one commit of the branch. A write looks at one with its own changes over it. */
export interface Snapshot {
  readonly commit: Commit
  readonly paths: ReadonlySet<string>
  /** The ones that are there, by path. */
  readonly texts: (paths: Iterable<string>) => Effect.Effect<ReadonlyMap<string, string>, GitError>
}

export const textAt = (snapshot: Snapshot, path: string) => Effect.map(snapshot.texts([path]), (texts) => texts.get(path))

/** The same files with some of them written, or taken out: the ones with `null`. */
export const withFiles = (snapshot: Snapshot, files: ReadonlyMap<string, string | null>): Snapshot => ({
  commit: snapshot.commit,
  paths: new Set([...snapshot.paths, ...files.keys()].filter((path) => files.get(path) !== null)),
  texts: (paths) => {
    const all = [...paths]
    return Effect.map(snapshot.texts(all.filter((path) => !files.has(path))), (kept) =>
      new Map([...kept, ...all.flatMap((path) => typeof files.get(path) === "string" ? [[path, files.get(path)!] as const] : [])]))
  }
})

/**
 * Reads the branch, always from its last commit. What was read stays in memory by its blob, so that who lives long, as
 * the plugins of dsh, reads again only what changed.
 */
export const openBranch = Effect.fnUntraced(function*(project: string) {
  const git = yield* Git
  const read = new Map<string, string>()
  let last: Snapshot | undefined

  const textsOf = Effect.fnUntraced(function*(blobs: ReadonlySet<string>) {
    const found = new Map([...blobs].flatMap((blob) => read.has(blob) ? [[blob, read.get(blob)!] as const] : []))
    if (found.size === blobs.size) return found
    // Each header has a word that no record can have, so a text is found whatever it says
    const mark = randomUUID()
    const answer = yield* git.run(project, ["cat-file", `--batch=${mark} %(objectname)`], {
      stdin: [...blobs].filter((blob) => !found.has(blob)).map((blob) => `${blob}\n`).join("")
    })
    for (const part of answer.split(`${mark} `).slice(1)) {
      const end = part.indexOf("\n")
      found.set(part.slice(0, end), part.slice(end + 1, -1))
    }
    for (const [blob, text] of found) read.set(blob, text)
    return found
  })

  const snapshotOf = Effect.fnUntraced(function*(commit: Commit) {
    const lines = (yield* git.run(project, ["ls-tree", "-r", "-z", "--full-tree", commit])).split("\0").filter((line) => line !== "")
    const blobs = new Map(lines.map((line) => {
      const tab = line.indexOf("\t")
      return [line.slice(tab + 1), line.slice(0, tab).split(" ")[2]!] as const
    }))
    const now = new Set(blobs.values())
    for (const blob of read.keys()) if (!now.has(blob)) read.delete(blob)
    const snapshot: Snapshot = {
      commit,
      paths: new Set(blobs.keys()),
      texts: Effect.fnUntraced(function*(paths) {
        const there = [...paths].filter((path) => blobs.has(path))
        const found = yield* textsOf(new Set(there.map((path) => blobs.get(path)!)))
        return new Map(there.map((path) => [path, found.get(blobs.get(path)!)!]))
      })
    }
    return snapshot
  })

  /** Fails when the project has no records: only `init` and a clone bring the branch. */
  const commit = Effect.gen(function*() {
    const found = yield* git.resolve(project, recordsRef)
    return found === undefined
      ? yield* new Unavailable({
        needs: `the branch ${recordsBranch}`,
        says: `it is not in ${project}. \`mstack init\` makes it in a new project, and in a clone \`${takeFromRemote}\` brings it`
      })
      : Commit.make(found)
  })

  const now = Effect.gen(function*() {
    const at = yield* commit
    if (last?.commit !== at) last = yield* snapshotOf(at)
    return last
  })

  return { commit, now }
})

export type Branch = Effect.Success<ReturnType<typeof openBranch>>
