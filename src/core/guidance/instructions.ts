import { Effect } from "effect"
import { posix } from "node:path"
import { Git } from "../services/platform.ts"
import type { Fact } from "./template.ts"
import { inline } from "./words.ts"

// What the project says of its code: `CLAUDE.md` and `AGENTS.md`, always of the base. In the change they are a text of
// whoever writes it, and could give orders to its own reviewer.

const names = ["CLAUDE.md", "AGENTS.md"]
/** How many files one may include, one inside the other. */
const deepest = 5

/** `@docs/style.md`, outside of code. `~` and what is above the project are of a person's computer. */
const includesOf = (line: string): ReadonlyArray<string> =>
  [...line.replaceAll(/`[^`]*`/g, "").matchAll(/(?:^|\s)@((?:\.{1,2}\/)?[\p{L}\p{M}\w.-][\p{L}\p{M}\w./-]*\.\w+)/gu)].map(([, path]) => path!)

/** The file, and after it the ones that it includes and that are in the project. Each one once. */
const withIncluded = Effect.fnUntraced(function*(repo: string, commit: string, first: string, read: Set<string>) {
  const git = yield* Git
  const found: Array<string> = []
  const visit = (path: string, depth: number): Effect.Effect<void, Effect.Error<ReturnType<typeof git.readFile>>> =>
    Effect.gen(function*() {
      if (read.has(path) || path.startsWith("../") || depth > deepest) return
      const text = yield* git.readFile(repo, commit, path)
      if (text === undefined) return
      read.add(path)
      // A link of git is a file that has only the path of another one
      const link = !text.trim().includes("\n") && /^[\p{L}\p{M}\w./-]+\.\w+$/u.test(text.trim()) ? [text.trim()] : undefined
      if (link === undefined && text.trim() !== "") found.push(text.trim())
      let inCode = false
      const included = link ?? text.split("\n").flatMap((line) => {
        if (/^\s*(```|~~~)/.test(line)) inCode = !inCode
        return inCode ? [] : includesOf(line)
      })
      for (const one of included) yield* visit(posix.normalize(posix.join(posix.dirname(path), one)), depth + 1)
    })
  yield* visit(first, 0)
  return found
})

export const projectInstructions = Effect.fnUntraced(function*(repo: string, commit: string) {
  const git = yield* Git
  const read = new Set<string>()
  const texts = (yield* Effect.forEach(names, (name) => withIncluded(repo, commit, name, read))).flat()
  const below = (yield* git.listFiles(repo, commit)).filter((path) => path.includes("/") && names.includes(posix.basename(path)) && !read.has(path))
  const more = below.length === 0
    ? []
    : [`Before you touch these folders, read what they say of theirs: ${inline(below.map((path) => `\`${path}\``))}.`]
  if (texts.length + more.length === 0) return undefined
  return { text: [...texts, ...more].join("\n\n"), source: `${[...read].join(", ") || names.join(", ")} of ${commit.slice(0, 12)}` } satisfies Fact
})
