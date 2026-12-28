// What a page has, in lines that a model reads, as who uses a screen reader hears it.

interface Value {
  readonly value?: unknown
}

/** A node of `Accessibility.getFullAXTree`. */
export interface AxNode {
  readonly nodeId: string
  readonly ignored?: boolean
  readonly role?: Value
  readonly name?: Value
  readonly value?: Value
  readonly properties?: ReadonlyArray<{ readonly name: string; readonly value: Value }>
  readonly childIds?: ReadonlyArray<string>
  readonly parentId?: string
  readonly backendDOMNodeId?: number
}

/** The ones that only hold others, or repeat the text of who holds them. */
const silent = new Set([
  "generic", "none", "RootWebArea", "InlineTextBox", "LineBreak", "ListMarker", "LayoutTable", "LayoutTableRow", "LayoutTableCell",
  "LabelText", "MenuListPopup", "paragraph", "strong", "emphasis", "code", "mark", "superscript", "subscript"
])
/** They are inside of a sentence, so what is around them is the same line. */
const inline = new Set(["none", "strong", "emphasis", "code", "mark", "superscript", "subscript"])
/** What is inside of them is their value, that is said already. */
const whole = new Set(["textbox", "searchbox", "spinbutton"])
const said = ["checked", "disabled", "expanded", "invalid", "level", "pressed", "required", "selected"]

const textOf = (its: Value | undefined): string => String(its?.value ?? "").replaceAll(/\s+/g, " ").trim()

const stateOf = ({ properties = [], value }: AxNode): string => {
  const its = properties.filter(({ name, value }) => said.includes(name) && value.value !== false && value.value !== "false")
    .map(({ name, value }) => value.value === true || value.value === "true" ? name : `${name}=${String(value.value)}`)
  return [...(value === undefined ? [] : [`value=${JSON.stringify(textOf(value))}`]), ...its].map((one) => ` ${one}`).join("")
}

const isUsed = ({ properties = [] }: AxNode) => properties.some(({ name, value }) => name === "focusable" && value.value === true)

/** One line for each thing. `[7]` is the reference of what can be used. */
export const linesOf = (nodes: ReadonlyArray<AxNode>, lineOfFrame: (node: AxNode) => ReadonlyArray<string> = () => []): ReadonlyArray<string> => {
  const byId = new Map(nodes.map((node) => [node.nodeId, node]))
  const lines: Array<string> = []
  /** What holds the text of the last line, when it was a text. */
  let sentence: AxNode | undefined
  /** `named`: the name of what is around it, that has its texts too. */
  const visit = (node: AxNode, depth: number, { block, named }: { readonly named: string; readonly block: AxNode }) => {
    const role = textOf(node.role)
    const name = textOf(node.name)
    const isText = role === "StaticText"
    if (isText && node.ignored !== true && name !== "" && !named.includes(name)) {
      if (sentence === block) lines[lines.length - 1] += ` ${name}`
      else lines.push(`${"  ".repeat(depth)}${name}`)
      sentence = block
    }
    const isShown = !isText && node.ignored !== true && role !== "RootWebArea" && (!silent.has(role) || isUsed(node))
    if (isShown) {
      const at = isUsed(node) && node.backendDOMNodeId !== undefined ? ` [${node.backendDOMNodeId}]` : ""
      lines.push(`${"  ".repeat(depth)}${role}${name === "" ? "" : ` ${JSON.stringify(name)}`}${at}${stateOf(node)}`)
      sentence = undefined
    }
    for (const line of lineOfFrame(node)) lines.push(`${"  ".repeat(depth + 1)}${line}`)
    if (isText || whole.has(role)) return
    const around = {
      named: role === "RootWebArea" || node.ignored === true || name === "" ? named : name,
      block: node.ignored === true || inline.has(role) ? block : node
    }
    for (const id of node.childIds ?? []) {
      const child = byId.get(id)
      if (child !== undefined) visit(child, isShown ? depth + 1 : depth, around)
    }
  }
  for (const node of nodes) if (node.parentId === undefined || !byId.has(node.parentId)) visit(node, 0, { named: "", block: node })
  return lines
}

const count = (lines: ReadonlyArray<string>) => {
  const all = new Map<string, number>()
  for (const line of lines) all.set(line, (all.get(line) ?? 0) + 1)
  return all
}
/** The lines of `from` that `others` does not have as many times. */
const without = (from: ReadonlyArray<string>, others: ReadonlyArray<string>) => {
  const left = count(others)
  return from.filter((line) => {
    const its = left.get(line) ?? 0
    left.set(line, its - 1)
    return its <= 0
  })
}

/** What is new and what is gone. After each click a whole page would cost more than what the click did. */
export const changesIn = (before: ReadonlyArray<string>, now: ReadonlyArray<string>): ReadonlyArray<string> => {
  const all = [...without(before, now).map((line) => `- ${line.trimStart()}`), ...without(now, before).map((line) => `+ ${line.trimStart()}`)]
  return all.length === 0 ? ["(nothing changed in the page)"] : all
}
