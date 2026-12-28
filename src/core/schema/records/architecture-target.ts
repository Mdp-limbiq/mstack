import { Schema } from "effect"
import { DatedId, Day, Positive, Slug, Text, TimeZone } from "../ids.ts"
import { StageId, stageIdOf } from "./architecture-stage.ts"
import { Cron } from "./documents.ts"
import { base, only, recordKind } from "./record.ts"

// The system at the goal of the owner, and the way there. A project has one.

/** What an architecture found that the system has to meet. */
export const NewCondition = Schema.Struct({
  says: Text,
  /** The record, the answer or the page where it comes from. */
  source: Text,
  /** Parts of the architecture, and points. */
  affects: Schema.Array(Slug)
})
export type NewCondition = typeof NewCondition.Type

export const TargetCondition = Schema.Struct({ id: Slug, ...NewCondition.fields, at: Day })
export type TargetCondition = typeof TargetCondition.Type

const eachOnce = Schema.makeFilter(
  (all: ReadonlyArray<{ readonly id: string }>) => new Set(all.map(({ id }) => id)).size === all.length,
  { expected: "each `id` once" }
)

export const Target = Schema.Struct({
  ...base,
  /** The target architecture that holds. One that only adds a condition does not change it. */
  from: DatedId,
  /** In the words of the owner. */
  goal: Text,
  /** `product.md`, or the id of the decision or of the request where the owner said it. */
  goal_source: Schema.optionalKey(Text),
  /** The current one. Null until the first is decided. */
  stage: Schema.NullOr(StageId),
  /** When its measures are read. */
  read_at: Schema.Struct({ cron: Cron, time_zone: TimeZone }),
  conditions: Schema.Array(TargetCondition).pipe(Schema.check(eachOnce)),
  /** All of them. `behaviour`: the owner said it. `amount`: the architect worked it out. */
  stages: Schema.Array(Schema.Struct({ n: Positive, slug: Slug, because: Schema.String, line: Text })).pipe(
    Schema.check(Schema.makeFilter((all) => all.every(({ n }, at) => at === 0 || n > all[at - 1]!.n), { expected: "the stages in order, each `n` once" }))
  )
})
export type Target = typeof Target.Type

/** The names of its stages, in order. */
export const stagesOf = ({ stages }: Pick<Target, "stages">): ReadonlyArray<StageId> => stages.map(stageIdOf)

export const architectureTargetRecord = recordKind({
  kind: "architecture-target",
  path: only("architecture/target.md"),
  form: "markdown",
  header: Target,
  headings: [],
  rules: []
})
