import { describe, expect, it } from "vitest"
import type { AxNode } from "./page-text.ts"
import { changesIn, linesOf } from "./page-text.ts"

const value = (its: unknown) => ({ value: its })
/** The nodes in order, each one with its depth, as a page has them. */
const tree = (...nodes: ReadonlyArray<readonly [depth: number, role: string, name: string, rest?: Partial<AxNode>]>): ReadonlyArray<AxNode> => {
  const parentOf = (at: number) => nodes.findLastIndex(([depth], before) => before < at && depth < nodes[at]![0])
  return nodes.map(([, role, name, rest], at) => ({
    nodeId: String(at),
    role: value(role),
    name: value(name),
    childIds: nodes.flatMap((_, child) => parentOf(child) === at ? [String(child)] : []),
    ...(parentOf(at) === -1 ? {} : { parentId: String(parentOf(at)) }),
    ...rest
  }))
}
const used = (id: number, ...more: ReadonlyArray<readonly [string, unknown]>): Partial<AxNode> => ({
  backendDOMNodeId: id,
  properties: [["focusable", true] as const, ...more].map(([name, its]) => ({ name, value: value(its) }))
})

describe("a page in lines", () => {
  it("gives a reference to what can be used, with its state", () => {
    expect(linesOf(tree(
      [0, "RootWebArea", "Facturas"],
      [1, "checkbox", "Pagada", used(7, ["checked", "true"], ["required", false])],
      [1, "textbox", "Fecha", { ...used(9, ["invalid", "false"]), value: value("ayer") }],
      [2, "StaticText", "ayer"]
    ))).toEqual(["checkbox \"Pagada\" [7] checked", "textbox \"Fecha\" [9] value=\"ayer\""])
  })

  it("puts the pieces of a sentence in one line, and does not repeat a name", () => {
    expect(linesOf(tree(
      [0, "RootWebArea", ""],
      [1, "paragraph", ""],
      [2, "StaticText", "Hay"],
      [2, "strong", ""],
      [3, "StaticText", "3"],
      [2, "StaticText", "facturas"],
      [1, "button", "Guardar", used(4)],
      [2, "StaticText", "Guardar"],
      [1, "paragraph", ""],
      [2, "StaticText", "Otra cosa"]
    ))).toEqual(["Hay 3 facturas", "button \"Guardar\" [4]", "Otra cosa"])
  })

  it("puts what a frame has under it", () => {
    expect(linesOf(tree([0, "RootWebArea", ""], [1, "Iframe", "Pago"]), ({ name }) => name?.value === "Pago" ? ["button \"Pagar\""] : []))
      .toEqual(["Iframe \"Pago\"", "  button \"Pagar\""])
  })

  it("says only what changed", () => {
    expect(changesIn(["a", "b", "b"], ["b", "  c"])).toEqual(["- a", "- b", "+ c"])
    expect(changesIn(["a"], ["a"])).toEqual(["(nothing changed in the page)"])
  })
})
