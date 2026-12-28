import { Schema } from "effect"
import { MilestoneId, Text } from "../ids.ts"
import { when } from "../rule.ts"
import type { BacklogItem } from "./backlog.ts"
import type { ProductAsk } from "./product-ask.ts"
import { base, only, recordKind } from "./record.ts"

export const Milestone = Schema.Struct({
  id: MilestoneId,
  title: Text,
  state: Schema.Literals(["open", "done"]),
  done_when: Schema.optionalKey(Schema.Array(Text)),
  /** What showed that it is done. */
  evidence: Schema.optionalKey(Schema.NullOr(Schema.Array(Text))),
  /** Which mistake came back, and what stops it now. */
  lesson: Schema.optionalKey(Schema.NullOr(Text))
})
export type Milestone = typeof Milestone.Type

export const Milestones = Schema.Struct({ ...base, milestones: Schema.Array(Milestone) })
export type Milestones = typeof Milestones.Type

type Item = Pick<BacklogItem, "milestone" | "state">
type Trial = Pick<ProductAsk, "milestone" | "state">

/** Nothing of it is left to do, and the owner did not answer its trial yet. */
export const isWithOwner = ({ id }: Milestone, items: ReadonlyArray<Item>, asks: ReadonlyArray<Trial>): boolean =>
  asks.some(({ milestone, state }) => milestone === id && (state === "asked" || state === "answered")) &&
  !items.some(({ milestone, state }) => milestone === id && (state === "open" || state === "blocked"))

/** In the order of the owner: the first one that is open. Nothing waits for one that is with the owner, so it is passed over. */
export const activeMilestone = (milestones: Milestones | undefined, items: ReadonlyArray<Item>, asks: ReadonlyArray<Trial>): Milestone | undefined =>
  milestones?.milestones.find((one) => one.state === "open" && !isWithOwner(one, items, asks))

export const milestonesRecord = recordKind({
  kind: "milestones",
  path: only("milestones.yaml"),
  form: "yaml",
  header: Milestones,
  headings: [],
  rules: [
    {
      id: "milestone-once",
      satisfy: "Give each milestone its own id",
      broken: ({ header }) =>
        header.milestones.flatMap(({ id }, at) => when(header.milestones.findIndex((one) => one.id === id) !== at, `${id} is there twice`))
    }
  ]
})
