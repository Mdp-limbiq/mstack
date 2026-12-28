import { Schema } from "effect"
import { DatedId } from "../ids.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

// Something that this product does, because of what it is, that the system could fail to hold.

export const Point = Schema.Struct({
  ...base,
  /** The architecture that worked on it last. While that one is open, nobody else writes it. */
  from: DatedId,
  states: Schema.optionalKey(Schema.Array(Schema.Json)),
  decided: Schema.NullOr(Schema.Array(Schema.Json))
})
export type Point = typeof Point.Type

export const architecturePointRecord = recordKind({
  kind: "architecture-point",
  path: oneOfMany("architecture/points"),
  form: "markdown",
  header: Point,
  headings: [],
  rules: []
})
