import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import type { TreeEdit } from "../core/services/platform.ts"
import { ask, git, names, parts, refused } from "./git-command.ts"

/** An index of its own, so the one of the project and its lock are never touched. */
const withIndex = <A, E>(use: (env: Readonly<Record<string, string>>) => Effect.Effect<A, E>) =>
  Effect.acquireUseRelease(
    Effect.sync(() => join(tmpdir(), `mstack-index-${randomUUID()}`)),
    (path) => use({ GIT_INDEX_FILE: path }),
    (path) => Effect.promise(() => Promise.all([rm(path, { force: true }), rm(`${path}.lock`, { force: true })]))
  )

/** A path that ends with `/` is a folder with all of it, and only a removal can name one. */
export const editTree = Effect.fnUntraced(function*(repo: string, from: string | null, edits: ReadonlyArray<TreeEdit>) {
  if (from !== null) yield* names("read-tree", [from])
  return yield* withIndex((env) =>
    Effect.gen(function*() {
      yield* git(repo, from === null ? ["read-tree", "--empty"] : ["read-tree", from], { env })
      const existing = edits.length === 0
        ? []
        : parts(yield* git(repo, ["ls-files", "-s", "-z", "--", ...edits.map((edit) => edit.path)], { env }))
      const modes = new Map(existing.map((line) => [line.slice(line.indexOf("\t") + 1), line.slice(0, 6)]))
      const lines = yield* Effect.forEach(edits, ({ content, path }) => {
        if (content === null) {
          const inside = [...modes.keys()].filter((each) => path.endsWith("/") ? each.startsWith(path) : each === path)
          return Effect.succeed(inside.map((each) => `0 ${"0".repeat(40)}\t${each}\0`).join(""))
        }
        return Effect.map(
          git(repo, ["hash-object", "-w", "--stdin"], { stdin: content }),
          (blob) => `${modes.get(path) ?? "100644"} ${blob.trim()}\t${path}\0`
        )
      }, { concurrency: 8 })
      const index = yield* ask(repo, ["update-index", "-z", "--index-info"], { env, stdin: lines.join("") })
      // Git leaves out a path such as `../x` or `.git/x` with a line that says so, and ends with 0.
      if (index.exitCode !== 0 || index.stderr !== "") return yield* refused("update-index", index.exitCode, index.stderr)
      return (yield* git(repo, ["write-tree"], { env })).trim()
    })
  )
})
