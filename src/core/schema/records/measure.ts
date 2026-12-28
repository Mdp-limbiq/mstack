import { Schema } from "effect"
import { Text, Time } from "../ids.ts"
import { rowsFile } from "./rows.ts"

/** What was measured in production. */
export const Measure = Schema.Struct({
  at: Time,
  /** As a trigger names it. */
  measure: Text,
  value: Schema.FiniteFromString,
  unit: Text
})
export type Measure = typeof Measure.Type

export const measureRows = rowsFile({
  path: "infrastructure/measures.tsv",
  columns: ["at", "measure", "value", "unit"],
  row: Measure,
  cells: ({ value, ...rest }) => ({ ...rest, value: String(value) })
})
