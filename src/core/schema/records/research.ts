import { Schema } from "effect"
import { Address } from "../address.ts"
import { Uuid } from "../ids.ts"
import { when } from "../rule.ts"
import { base, fromOldSystem, oneOfMany, recordKind, under } from "./record.ts"

export const Research = Schema.Struct({
  ...base,
  state: Schema.Literals(["asked", "answered", "dropped"]),
  asked_by: Address,
  /** For a retry after the record was written but the call was not kept. */
  asked_in: Schema.optionalKey(Uuid),
  known: Schema.String,
  model: Schema.Literals(["any", "other"])
})
export type Research = typeof Research.Type

export const researchRecord = recordKind({
  kind: "research",
  path: oneOfMany("research"),
  form: "markdown",
  header: Research,
  headings: [],
  rules: [
    {
      id: "research-question",
      satisfy: "Write the question under `## Question`",
      broken: (record) => when(!fromOldSystem(record) && under(record, "Question") === "", "it has no question")
    }
  ]
})
