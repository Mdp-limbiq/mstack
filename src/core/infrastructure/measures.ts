import { Schema } from "effect"
import { measureRows } from "../schema/records/measure.ts"
import type { Measure } from "../schema/records/measure.ts"
import { Moment } from "./evidence.ts"
import type { EvidenceFile } from "./evidence.ts"
import { lineOf } from "./outside.ts"

const Line = Schema.Struct({ at: Moment, measure: lineOf(100), value: Schema.Finite, unit: lineOf(50) })

export const measuresFile: EvidenceFile<typeof Line.Type, Measure> = {
  name: "measures.ndjson",
  one: "a measure",
  form: `{"at": "<time with its zone>", "measure": "<name>", "value": <number>, "unit": "<unit>"}`,
  line: Line,
  keep: ({ at, measure, unit, value }) => ({ at, measure: measure.trim(), value, unit: unit.trim() }),
  written: measureRows.print
}
