import { Schema } from "effect"
import { DatedId, Positive, Slug, Text } from "../ids.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

// A step on the way to the target, the least that today's real use needs.

/** `<n>-<slug>`: the name of its file. */
export const StageId = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[1-9]\d*-[a-z0-9]+(-[a-z0-9]+)*$/, { expected: "a stage, <n>-<slug>, such as 2-growth" })),
  Schema.brand("StageId")
)
export type StageId = typeof StageId.Type
export const stageIdOf = ({ n, slug }: { readonly n: number; readonly slug: string }): StageId => StageId.make(`${n}-${slug}`)

const Value = Schema.NullOr(Schema.Finite)

export const Trigger = Schema.Struct({
  id: Slug,
  measure: Schema.String,
  unit: Schema.String,
  when: Schema.Literals(["over", "under"]),
  near: Value,
  full: Value,
  /** Why `near` leaves enough time to build the move. */
  lead: Schema.String
})
export type Trigger = typeof Trigger.Type

export const ArchitectureStage = Schema.Struct({
  ...base,
  n: Positive,
  state: Schema.Literals(["next", "current", "past"]),
  /** The architecture that decided it. */
  from: DatedId,
  triggers: Schema.Array(Trigger),
  cost: Schema.Array(Schema.Struct({ provider: Text, monthly: Schema.Finite, currency: Text, source: Text }))
})
export type ArchitectureStage = typeof ArchitectureStage.Type

export const architectureStageRecord = recordKind({
  kind: "architecture-stage",
  path: oneOfMany("architecture/stages"),
  form: "markdown",
  header: ArchitectureStage,
  headings: [],
  rules: []
})
