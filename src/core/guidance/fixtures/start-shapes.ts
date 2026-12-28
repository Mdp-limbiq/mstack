import { Result, Schema } from "effect"
import { parseYaml, printYaml } from "../../schema/codec.ts"
import type { BacklogItem, Milestones } from "../../schema/records/index.ts"
import { read } from "./texts.ts"

// The shape that the guide `start-a-project` gives to the first milestones in each way to start, and the records that a
// general CTO writes from it.

export const StartWay = Schema.Literals(["screen", "data", "thin", "sources-screen-wire"])
type StartWay = typeof StartWay.Type

export const guide = read("work/start-a-project.md")

type Milestone = Milestones["milestones"][number]

export interface Shape {
  /** When the look at a source is enough. Only of the way that begins with one. */
  readonly enough?: string
  readonly milestones: ReadonlyArray<Pick<Milestone, "id" | "title" | "done_when">>
  readonly items: ReadonlyArray<Pick<BacklogItem, "milestone" | "state" | "opens" | "kind" | "touches"> & { readonly title: string; readonly blocked_by?: string }>
}

/** The part of the guide about one way: from its heading to the next one. `text`: the guide as somebody got it. */
export const partOf = (way: StartWay, text = guide): string => {
  const [, after] = text.split(`\n## \`${way}\`\n`)
  if (after === undefined) throw new Error(`the guide has no part about ${way}`)
  return after.split("\n## ")[0]!
}

export const shapeOf = (way: StartWay, text = guide): Shape => {
  const blocks = [...partOf(way, text).matchAll(/^~~~yaml\n([\s\S]*?)^~~~$/gm)]
  if (blocks.length !== 1) throw new Error(`the guide has ${blocks.length} shapes for ${way}`)
  return Result.getOrThrow(parseYaml(blocks[0]![1]!)) as Shape
}

/** `milestones.yaml`, whole. One that says nothing else is open. */
export const milestonesOf = ({ milestones }: { readonly milestones: ReadonlyArray<Shape["milestones"][number] & Partial<Milestone>> }, rev: number): string =>
  printYaml({ format: "2.0", rev, milestones: milestones.map((one) => ({ state: "open", evidence: null, lesson: null, ...one })) })

const prepared = { goal: "Ana ve qué cocina cada noche", left_out: "Los otros días", proof: "Poner 6 personas y ver las cenas" }

interface Whose {
  readonly line: string
  readonly request: string
}
const idOf = (line: string, number: number) => `${line.toUpperCase()}-00${number}`
/** An item with what the guide says that is as always. */
const textOf = (title: string, number: number, { line, request }: Whose, its: object) =>
  `---\n${
    printYaml({
      format: "2.0",
      rev: 1,
      id: idOf(line, number),
      line,
      priority: number * 10,
      request,
      after: [],
      blocked_by: null,
      serves: "Que Ana sepa qué cocinar cada noche",
      ...its
    })
  }---\n# ${title}\n`

/** `before`: how many items the line has already. */
export const itemsOf = ({ items }: Shape, whose: Whose, before = 0) =>
  items.map(({ title, ...its }, at) => {
    const number = before + at + 1
    const full = its.opens === "itself" ? { ...its, ...prepared } : its
    return {
      id: idOf(whose.line, number),
      milestone: its.milestone,
      text: textOf(title, number, whose, full),
      /** The same one when what it waited for arrived. */
      opened: textOf(title, number, whose, { ...full, ...prepared, touches: its.touches ?? ["src"], state: "open", blocked_by: null, opens: "itself" })
    }
  })
