import type { BriefLine } from "../services/guidance.ts"
import { wordsIn } from "../schema/records/record.ts"
import { cut, mostWords } from "./words.ts"

// The templates of the prompts: `{{slot}}`, `{{#if slot}}…{{/if}}` and `{{#each list}}…{{/each}}`.

/** A fact, with the file, record or row that it comes from. */
export interface Fact {
  /** A function when it has a text that somebody wrote: with how many words of each one there is room for. */
  readonly text: string | ((most: number) => string)
  readonly source: string
  /** It is what the session is about, so it is cut only when everything else already was. */
  readonly isLast?: boolean
}

/** With how many words each text goes, and each one of what is cut last. */
export interface Room {
  readonly most: number
  readonly last: number
}
const wholeRoom: Room = { most: mostWords, last: mostWords }

/** Undefined: there is no such fact now, and its line is left out. */
export type Slots = { readonly [name: string]: Fact | ReadonlyArray<Slots> | undefined }

type Node =
  | { readonly _tag: "Text"; readonly text: string; readonly line: number }
  | { readonly _tag: "Slot"; readonly name: string }
  | { readonly _tag: "If" | "Each"; readonly name: string; readonly inside: ReadonlyArray<Node> }

const tag = /\{\{(?:(#if|#each) ([\w.]+)|(\/if|\/each)|([\w.]+))\}\}/g

export const parseTemplate = (text: string): ReadonlyArray<Node> => {
  const root: Array<Node> = []
  const open: Array<{ readonly tag: "If" | "Each"; readonly name: string; readonly inside: Array<Node> }> = []
  let from = 0
  let line = 1
  const into = () => open.at(-1)?.inside ?? root
  const addText = (piece: string) => {
    if (piece !== "") into().push({ _tag: "Text", text: piece, line })
    line += piece.split("\n").length - 1
  }
  for (const match of text.matchAll(tag)) {
    addText(text.slice(from, match.index))
    from = match.index + match[0].length
    const [, opens, name, closes, slot] = match
    if (opens !== undefined) open.push({ tag: opens === "#if" ? "If" : "Each", name: name!, inside: [] })
    else if (closes !== undefined) {
      const last = open.pop()
      if (last === undefined || (closes === "/if") !== (last.tag === "If")) throw new Error(`{{${closes}}} closes nothing in line ${line}`)
      into().push({ _tag: last.tag, name: last.name, inside: last.inside })
    } else into().push({ _tag: "Slot", name: slot! })
  }
  addText(text.slice(from))
  if (open.length > 0) throw new Error(`{{#…}} of ${open.at(-1)!.name} is not closed`)
  return root
}

/** Every name that a template reads. The ones inside of a list are `list.name`. */
export const slotsRead = (nodes: ReadonlyArray<Node>, known?: ReadonlyArray<string>): ReadonlySet<string> => {
  const names = new Set<string>()
  const visit = (items: ReadonlyArray<Node>, list?: string) => {
    for (const node of items) {
      if (node._tag === "Text") continue
      const name = list === undefined ? node.name : `${list}.${node.name}`
      // Only a condition can ask for a group, as in {{#if failed}} for failed.round.
      if (known !== undefined && !known.includes(name) && !(node._tag === "If" && known.some((key) => key.startsWith(`${name}.`)))) {
        throw new Error(`unknown slot ${name}`)
      }
      names.add(name)
      if (node._tag !== "Slot") visit(node.inside, node._tag === "Each" ? name : list)
    }
  }
  visit(nodes)
  return names
}

/** `failed` is there when `failed.round` is. */
const isThere = (slots: Slots, name: string): boolean =>
  Object.entries(slots).some(([one, value]) =>
    (one === name || one.startsWith(`${name}.`)) && value !== undefined && (!Array.isArray(value) || value.length > 0)
  )

export const textOf = ({ isLast = false, text }: Fact, room: Room = wholeRoom): string =>
  typeof text === "string" ? text : text(isLast ? room.last : room.most)

/** The role file and texts that must go whole never spend the room for facts. */
const unlimited = new Set(["project.instructions", "product.reply", "infrastructure.state", "decision.text", "attacks.text", "runbooks"])

interface Piece {
  readonly words?: number
  readonly pending?: boolean
  readonly text: string
  readonly source: string
  readonly isTemplate: boolean
  readonly isMissing: boolean
}

const piecesOf = (nodes: ReadonlyArray<Node>, slots: Slots, path: string, room: Room, whole = false): ReadonlyArray<Piece> =>
  nodes.flatMap((node): ReadonlyArray<Piece> => {
    switch (node._tag) {
      case "Text":
        return node.text.split(/(?<=\n)/).map((text, index) => ({
          text,
          source: `${path}:${node.line + index}`,
          isTemplate: true,
          isMissing: false
        }))
      case "Slot": {
        const value = slots[node.name]
        if (value === undefined || !("text" in value)) return [{ text: "", source: "", isTemplate: false, isMissing: true }]
        const says = textOf(value, room)
        if (says.trim() === "") return [{ text: "", source: "", isTemplate: false, isMissing: true }]
        return says.split(/(?<=\n)/).map((text) => ({
          text,
          source: value.source,
          isTemplate: false,
          isMissing: false,
          pending: node.name === "now",
          words: whole || unlimited.has(node.name) ? 0 : wordsIn(text)
        }))
      }
      case "If":
        return isThere(slots, node.name) ? piecesOf(node.inside, slots, path, room, whole) : []
      case "Each": {
        const all = slots[node.name]
        return Array.isArray(all) ? all.flatMap((one: Slots) => piecesOf(node.inside, one, path, room, whole || unlimited.has(node.name))) : []
      }
    }
  })

interface Line {
  readonly pieces: ReadonlyArray<Piece>
  readonly text: string
  readonly sources: ReadonlyArray<string>
  readonly ofTemplate: boolean
  readonly isMissing: boolean
}

const linesOf = (pieces: ReadonlyArray<Piece>): ReadonlyArray<Line> => {
  const lines: Array<Line> = []
  let now: Array<Piece> = []
  const end = () => {
    const text = now.map((piece) => piece.text).join("").replace(/\n$/, "")
    const facts = now.filter((piece) => !piece.isTemplate && piece.source !== "").map((piece) => piece.source)
    const own = now.filter((piece) => piece.isTemplate && piece.text.trim() !== "").map((piece) => piece.source)
    lines.push({
      text,
      pieces: now,
      sources: [...new Set([...own, ...facts])],
      ofTemplate: facts.length === 0,
      isMissing: now.some((piece) => piece.isMissing)
    })
    now = []
  }
  for (const piece of pieces) {
    now.push(piece)
    if (piece.text.endsWith("\n")) end()
  }
  if (now.length > 0) end()
  return lines
}

const isBlank = (line: Line | undefined) => line?.text.trim() === ""
const isLabel = (line: Line | undefined) => line !== undefined && line.ofTemplate && /^\*\*[^*]+\*\*$/.test(line.text)
/** `What the writer did with each one:`, that is of the lines right under it. */
const isIntroduction = (line: Line | undefined) => line !== undefined && line.ofTemplate && /^[^-*\s].*:$/.test(line.text)

/** Without the lines that have no fact, the labels that were left with nothing under them, and the holes that both leave. */
export const render = (
  template: { readonly path: string; readonly text: string },
  slots: Slots,
  room: Room = wholeRoom,
  budget = Infinity
) => {
  const known = linesOf(piecesOf(parseTemplate(template.text), slots, template.path, room))
    .filter((line) => !line.isMissing)
    .filter((line, at, all) => !isIntroduction(line) || (at + 1 < all.length && !isBlank(all[at + 1]) && !isLabel(all[at + 1])))
  const labelled = known.filter((line, at) => {
    if (!isLabel(line)) return true
    const next = known.slice(at + 1).find((one) => !isBlank(one))
    return next !== undefined && !isLabel(next)
  })
  const shown = labelled
    .filter((line, at) => !(isBlank(line) && line.ofTemplate && (at === 0 || isBlank(labelled[at - 1]))))
  // Even the shortest version can overflow, for example when a replacement repeats a slot.
  // Reserve what is pending before spending the rest, so no duty or wait for a limit disappears.
  let words = 0
  for (const line of shown) {
    for (const piece of line.pieces) if (piece.pending) words += piece.words ?? 0
  }
  const show = (piece: Piece) => {
    if (!piece.words || piece.pending) return piece.text
    const left = budget - words
    if (piece.words <= left) {
      words += piece.words
      return piece.text
    }
    if (left <= 0) return ""
    words += left
    return left === 1 ? "…" : cut(piece.text, left - 1)
  }
  const lines = shown.map(({ sources, pieces }): BriefLine => ({
    text: pieces.map(show).join("").replace(/\n$/, ""),
    source: sources.join(", ")
  }))
  return { words, lines }
}
