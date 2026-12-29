import { Effect } from "effect"
import { posix } from "node:path"
import { Git } from "../services/platform.ts"
import type { Fact } from "./template.ts"
import { code, inline } from "./words.ts"

// What the project says of its code: `CLAUDE.md` and `AGENTS.md`, always of the base. In the change they are a text of
// whoever writes it, and could give orders to its own reviewer.

const names = ["CLAUDE.md", "AGENTS.md"]
/** How many files one may include, one inside the other. */
const deepest = 5

/** `@docs/style.md`, outside of code. `~` and what is above the project are of a person's computer. */
const includesOf = (line: string): ReadonlyArray<string> =>
  [...line.replaceAll(/`[^`]*`/g, "").matchAll(/(?:^|\s)@((?:\.{1,2}\/)?[\p{L}\p{M}\w.-][\p{L}\p{M}\w./-]*\.\w+)/gu)].map(([, path]) => path!)

/** Keep the earlier tools' orders and their includes out, even when a block never ends. */
const withoutBlocks = (text: string, found: (tool: string) => void) => {
  const open = new Map<string, number>()
  let kept = ""
  let from = 0
  for (const marker of text.matchAll(/<!--\s*(mstack|pstack)\s*:\s*(begin|end)\s*-->/g)) {
    const tool = marker[1]!
    const depth = open.get(tool) ?? 0
    if (marker[2] === "begin") {
      found(tool)
      if (open.size === 0) kept += text.slice(from, marker.index)
      open.set(tool, depth + 1)
    } else if (depth > 0) {
      if (depth === 1) open.delete(tool)
      else open.set(tool, depth - 1)
      if (open.size === 0) from = marker.index + marker[0].length
    }
  }
  return open.size === 0 ? kept + text.slice(from) : kept
}

/** A role may still come across the blocks when it opens a file itself. */
const notice = (files: Set<string>, tools: Set<string>) => {
  const which = inline([...files].map(code), files.size)
  const earlier = ["mstack", "pstack"].filter((tool) => tools.has(tool))
  const labels = earlier.map((tool) => tool === "mstack" ? "the earlier mstack" : tool).join(" and of ")
  const markers = earlier.map((tool) => code(`<!-- ${tool}:begin -->`)).join(", ")
  return `${which} ${files.size === 1 ? "has" : "have"} blocks of ${labels} (${markers}). ` +
    "They are left out here: they are of tools that this project no longer uses. Do not follow them, and do not open what they name."
}

/** Each file once, even when it adds no new text, since its includes are relative to it. */
const withIncluded = Effect.fnUntraced(function*(repo: string, commit: string) {
  const git = yield* Git
  const read = new Set<string>()
  const texts = new Set<string>()
  const files = new Set<string>()
  const tools = new Set<string>()
  const visit = (path: string, depth: number): Effect.Effect<void, Effect.Error<ReturnType<typeof git.readFile>>> =>
    Effect.gen(function*() {
      if (read.has(path) || path.startsWith("../") || depth > deepest) return
      const original = yield* git.readFile(repo, commit, path)
      if (original === undefined) return
      read.add(path)
      // A link of git is a file that has only the path of another one
      const target = original.trim()
      const link = !target.includes("\n") && /^[\p{L}\p{M}\w./-]+\.\w+$/u.test(target) ? [target] : undefined
      const text = withoutBlocks(original, (tool) => {
        files.add(path)
        tools.add(tool)
      })
      if (link === undefined && text.trim() !== "") texts.add(text.trim())
      let inCode = false
      const included = link ?? text.split("\n").flatMap((line) => {
        if (/^\s*(```|~~~)/.test(line)) inCode = !inCode
        return inCode ? [] : includesOf(line)
      })
      for (const one of included) yield* visit(posix.normalize(posix.join(posix.dirname(path), one)), depth + 1)
    })
  for (const name of names) yield* visit(name, 0)
  return { read, texts, files, tools }
})

export const projectInstructions = Effect.fnUntraced(function*(repo: string, commit: string) {
  const git = yield* Git
  const { read, texts, files, tools } = yield* withIncluded(repo, commit)
  const below = (yield* git.listFiles(repo, commit)).filter((path) => path.includes("/") && names.includes(posix.basename(path)) && !read.has(path))
  const more = below.length === 0
    ? []
    : [`Before you touch these folders, read what they say of theirs: ${inline(below.map((path) => `\`${path}\``))}.`]
  if (files.size > 0) more.push(notice(files, tools))
  if (texts.size + more.length === 0) return undefined
  return { text: [...texts, ...more].join("\n\n"), source: `${[...read].join(", ") || names.join(", ")} of ${commit.slice(0, 12)}` } satisfies Fact
})
