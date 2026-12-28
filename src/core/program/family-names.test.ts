import { describe, expect, it } from "@effect/vitest"
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

// How something is built is its `architecture`, and an `architect` writes it. The word design is only for how a product
// looks, which is the owner's. Two words for one thing, or one for two, and a role takes the one for the other.

const root = fileURLToPath(new URL("../../../", import.meta.url))
/** This file has to say the word. */
const own = join("src", "core", "program", "family-names.test.ts")

/** What may have the word, and nothing else in its line may. */
const allowed: ReadonlyArray<RegExp> = [
  /visual design/gi,
  // The owner's skill for diagrams
  /(?<![\w-])diagram-design(?![\w-])/g,
  /docs\/evidence\/[\w-]*design[\w-]*\.md/g,
  // The program of macOS that signs
  /\bcodesign\b/g,
  // What pstack calls its own parts, in the line that says what was taken from it
  /design red flags|exhaust-the-design-space|redesign-from-first-principles/g
]

const isLeft = (text: string) => /design/i.test(allowed.reduce((rest, one) => rest.replaceAll(one, ""), text))

/** The words of an instruction are read by `npm run texts`, that warns. Here are the names of files, and the code. */
const files = ["src", "guidance", "test"].flatMap((folder) =>
  readdirSync(join(root, folder), { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile())
    .map((one) => join(one.parentPath, one.name).slice(root.length)))
const linesOf = (file: string) => readFileSync(join(root, file), "utf8").split("\n").map((text, at) => ({ at: `${file}:${at + 1}`, text }))

describe("the word design", () => {
  it("is in the name of no file", () => {
    expect(files.length).toBeGreaterThan(500)
    expect(files.filter((file) => /design/i.test(file))).toEqual([])
  })

  it("is only where it is of how a product looks or of somebody else", () => {
    const left = files.filter((file) => file !== own && !file.startsWith(join("guidance", "/"))).flatMap(linesOf).filter(({ text }) => isLeft(text))
    expect(left.map(({ at, text }) => `${at}: ${text.trim()}`)).toEqual([])
  })

  it.each([
    ["The owner decides visual design and money", false],
    ["The owner's skill `diagram-design`", false],
    ["other-diagram-design", true],
    ["diagram-design-tool", true],
    ["docs/evidence/efficiency-design.md, section 5", false],
    ["`codesign -s -`", false],
    ["Adapted from pstack: exhaust-the-design-space", false],
    ["Ask for one with `mstack design ask`", true],
    ["The visual design of a design", true],
    ["designerSlots", true]
  ])("in «%s» is left: %s", (text, left) => expect(isLeft(text)).toBe(left))

  it("is «arquitectura» for the owner, and «diseño» only for how it looks", () => {
    const said = files.filter((file) => file.startsWith(join("src", "owner-text", "/"))).flatMap(linesOf).filter(({ text }) => /diseñ/i.test(text))
    expect(said.map(({ text }) => text.trim().slice(0, 48))).toEqual([])
  })
})
