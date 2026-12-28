// Changes in the text of a JSON file that belongs to the owner: what is not touched keeps its bytes, its order and its
// spaces. The text has to be JSON already: `JSON.parse` says so before.

interface Span {
  readonly start: number
  readonly end: number
}
interface Member extends Span {
  readonly key: string
  readonly value: Node
}
type Node =
  | Span & { readonly kind: "object"; readonly inside: ReadonlyArray<Member> }
  | Span & { readonly kind: "array"; readonly inside: ReadonlyArray<Node> }
  | Span & { readonly kind: "other" }

const read = (text: string): Node => {
  let at = 0
  const skip = () => {
    while (/\s/.test(text[at] ?? "")) at++
  }
  const word = (): Span => {
    const start = at
    if (text[at] === "\"") {
      at++
      while (text[at] !== "\"") at += text[at] === "\\" ? 2 : 1
      at++
    } else {
      while (/[^\s,\]}]/.test(text[at] ?? "")) at++
    }
    return { start, end: at }
  }
  const list = <A>(close: string, one: () => A): ReadonlyArray<A> => {
    const all: Array<A> = []
    at++
    skip()
    while (text[at] !== close) {
      all.push(one())
      skip()
      if (text[at] === ",") at++
      skip()
    }
    at++
    return all
  }
  const node = (): Node => {
    skip()
    const start = at
    if (text[at] === "[") return { kind: "array", inside: list("]", node), start, end: at }
    if (text[at] !== "{") return { kind: "other", ...word() }
    const inside = list("}", (): Member => {
      const name = word()
      skip()
      at++
      const value = node()
      return { key: JSON.parse(text.slice(name.start, name.end)) as string, value, start: name.start, end: value.end }
    })
    return { kind: "object", inside, start, end: at }
  }
  return node()
}

export type Path = ReadonlyArray<string | number>

const find = (text: string, path: Path): Node | undefined =>
  path.reduce<Node | undefined>((node, step) => {
    if (node?.kind === "array" && typeof step === "number") return node.inside[step]
    // Of a name that is there twice, JSON takes the last
    if (node?.kind === "object") return node.inside.findLast(({ key }) => key === step)?.value
    return undefined
  }, read(text))

const cut = (text: string, { end, start }: Span, instead = "") => text.slice(0, start) + instead + text.slice(end)

/** The spaces at the beginning of the line where something is. */
const spacesBefore = (text: string, at: number) => /^[ \t]*/.exec(text.slice(text.lastIndexOf("\n", at - 1) + 1))![0]
const startsItsLine = (text: string, at: number) => text.slice(text.lastIndexOf("\n", at - 1) + 1, at).trim() === ""

const printed = (value: unknown, spaces: string) => JSON.stringify(value, null, 2).replaceAll("\n", `\n${spaces}`)

/** At the end of a list, or as the last key of an object when `key` is given. */
export const add = (text: string, path: Path, value: unknown, key?: string): string => {
  const node = find(text, path)
  if (node === undefined || node.kind !== (key === undefined ? "array" : "object")) throw new Error(`there is no ${key === undefined ? "list" : "object"} at ${path.join(".")}`)
  const content = (spaces: string) => `${key === undefined ? "" : `${JSON.stringify(key)}: `}${printed(value, spaces)}`
  const last = node.inside.at(-1)
  if (last === undefined) {
    const outer = spacesBefore(text, node.start)
    const [open, close] = [text[node.start]!, text[node.end - 1]!]
    return cut(text, node, `${open}\n${outer}  ${content(`${outer}  `)}\n${outer}${close}`)
  }
  const spaces = spacesBefore(text, last.start)
  const between = startsItsLine(text, last.start) ? `,\n${spaces}` : ", "
  return cut(text, { start: last.end, end: last.end }, between + content(spaces))
}

/** What was at `path`, with the comma that it no longer needs. */
export const takeOut = (text: string, path: Path): string => {
  const parent = find(text, path.slice(0, -1))
  if (parent === undefined || parent.kind === "other") return text
  const step = path.at(-1)!
  const at = parent.kind === "array" ? Number(step) : parent.inside.findLastIndex(({ key }) => key === step)
  const { [at]: its, [at - 1]: before, [at + 1]: after } = parent.inside
  if (its === undefined) return text
  if (before !== undefined) return cut(text, { start: before.end, end: its.end })
  if (after !== undefined) return cut(text, { start: its.start, end: after.start })
  return cut(text, { start: parent.start + 1, end: parent.end - 1 })
}
