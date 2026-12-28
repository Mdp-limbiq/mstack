import { Effect } from "effect"
import { join } from "node:path"
import type { Where } from "./folder.ts"

// The files that somebody told git not to look at, with `git update-index --skip-worktree` or `--assume-unchanged`.
// `git status` says nothing of what is written in them, and a merge writes over one that was deleted.

/** Which of these paths git does not look at in the folder. */
export const unwatchedIn = Effect.fnUntraced(function*({ files, git }: Where, folder: string, paths: ReadonlyArray<string>) {
  const wanted = new Set(paths)
  const all = (yield* git.run(folder, ["ls-files", "-v", "-z"])).split("\0")
    .map((line) => ({ tag: line.slice(0, 1), path: line.slice(2) }))
    .filter(({ path, tag }) => /[a-zS]/.test(tag) && wanted.has(path))
  const isSparse = (yield* git.run(folder, ["config", "--type=bool", "--default=false", "--get", "core.sparseCheckout"])).trim() === "true"
  // In a sparse checkout it is git that leaves them out of the folder, and a merge does not bring them. One inside of what a
  // person keeps has the mark because they put it, and they deleted it
  const marked = isSparse ? all.filter(({ tag }) => tag.toUpperCase() === "S") : []
  const kept = marked.length === 0 ? new Set<string>() : new Set(
    (yield* git.run(folder, ["sparse-checkout", "check-rules", "-z"], { stdin: marked.map(({ path }) => `${path}\0`).join("") }).pipe(
      // Git before 2.41 does not have it, and then all of them count as left out
      Effect.catchTag("GitRefused", () => Effect.succeed(""))
    )).split("\0")
  )
  const leftOut = yield* Effect.filter(marked.filter(({ path }) => !kept.has(path)), ({ path }) =>
    Effect.map(files.info(join(folder, path)), (info) => info === undefined))
  return { all: all.map(({ path }) => path), leftOut: new Set(leftOut.map(({ path }) => path)) }
})
