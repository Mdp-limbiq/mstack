import { Schema } from "effect"
import { Address } from "../address.ts"
import { Commit, DatedId, MilestoneId, Positive, Text, Time } from "../ids.ts"
import { when } from "../rule.ts"
import { base, oneOfMany, recordKind, under } from "./record.ts"

export const ProductFor = Schema.Literals(["sheet", "question", "trial"])
export type ProductFor = typeof ProductFor.Type

export const ProductAskState = Schema.Literals(["asked", "answered", "closed", "dropped"])
export type ProductAskState = typeof ProductAskState.Type

export const ProductAsk = Schema.Struct({
  ...base,
  for: ProductFor,
  state: ProductAskState,
  asked_by: Address,
  /** The base when it was asked. */
  commit: Commit,
  /** Only of a sheet: the ones that it is for now. */
  requests: Schema.Array(DatedId),
  /** Only of a trial. */
  milestone: Schema.NullOr(MilestoneId),
  /** Keep replies verbatim, even when a later draft replaces the sheet. */
  replies: Schema.optionalKey(Schema.Array(Schema.Struct({ rev: Positive, at: Time, by: Text, words: Text, understood: Schema.optionalKey(Text) }))),
  /** A closed ask keeps its own copy of the sheet. Old closes and trials have no copy. */
  closed: Schema.NullOr(Schema.Struct({ at: Time, words: Text, by: Schema.optionalKey(Text), text: Schema.optionalKey(Schema.String) }))
})
export type ProductAsk = typeof ProductAsk.Type

export const asked = "Qué se pide"
export const answered = "Respuesta"

export const productAskRecord = recordKind({
  kind: "product-ask",
  path: oneOfMany("product/asks"),
  form: "markdown",
  header: ProductAsk,
  headings: [asked, answered],
  rules: [
    {
      id: "product-asked",
      satisfy: `Write under \`## ${asked}\` what the role has to do`,
      broken: (record) => when(under(record, asked) === "", "it does not say what is asked")
    },
    {
      id: "product-ask-for",
      satisfy: "Only a sheet has `requests`, and only a trial has a `milestone`",
      broken: ({ header }) => [
        ...when(header.for !== "sheet" && header.requests.length > 0, `a ${header.for} has requests`),
        ...when((header.for === "trial") !== (header.milestone !== null), header.for === "trial" ? "a trial has no milestone" : `a ${header.for} has a milestone`)
      ]
    }
  ]
})
