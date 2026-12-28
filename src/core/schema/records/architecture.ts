import { Schema } from "effect"
import { Address } from "../address.ts"
import { DatedId, ItemId, Slug, Text, Time, Uuid } from "../ids.ts"
import { StageId } from "./architecture-stage.ts"
import { NewCondition } from "./architecture-target.ts"
import { NeededCredential } from "./credentials.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

export const architectureKinds = ["target", "stage", "change"] as const
export const ArchitectureKind = Schema.Literals(architectureKinds)
export type ArchitectureKind = typeof ArchitectureKind.Type

export const Architecture = Schema.Struct({
  ...base,
  state: Schema.Literals(["drafting", "proposed", "decided", "superseded"]),
  asked_by: Address,
  items: Schema.Array(ItemId),
  must_hold: Schema.Array(Text),
  left_out: Schema.String,
  kind: ArchitectureKind,
  /** Kept for account reports and telemetry. */
  level: Schema.Literals([1, 2]),
  model: Schema.NullOr(Text),
  /** The points that it decides. */
  points: Schema.Array(Slug),
  /** Of one of the kind `stage`: which. Else null. */
  stage: Schema.NullOr(StageId),
  /** What it adds to the target. */
  conditions: Schema.Array(NewCondition),
  /** Who has to decide it. One from before says nothing, and it is who asked for it. */
  decided_by: Schema.optionalKey(Address),
  /** What it needs, also what nobody created yet. Never a value. One that was written before has none. */
  credentials: Schema.optionalKey(Schema.Array(NeededCredential)),
  /** The decided target or stage that ended with this one. */
  takes_place_of: Schema.NullOr(DatedId),
  closed: Schema.optionalKey(Schema.Struct({
    by: Schema.Union([Address, Schema.Literal("owner")]),
    at: Time,
    words: Text,
    decision: Schema.optionalKey(DatedId)
  })),
  /** Calls that created and handed over this architecture, also after a cut before saving the answer. */
  asked: Schema.optionalKey(Uuid),
  submitted: Schema.optionalKey(Uuid),
  pending: Schema.optionalKey(Schema.Array(DatedId)),
  fresh_read: Schema.optionalKey(Schema.NullOr(Uuid))
})
export type Architecture = typeof Architecture.Type

export const proposedHeading = "Proposed"

export const architectureRecord = recordKind({
  kind: "architecture",
  path: oneOfMany("architecture/adr"),
  form: "markdown",
  header: Architecture,
  headings: [],
  rules: []
})
