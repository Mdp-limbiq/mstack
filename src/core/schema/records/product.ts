import { Schema } from "effect"
import { DatedId, Positive, Text, Time } from "../ids.ts"
import { base, only, recordKind } from "./record.ts"

/** The body is the sheet. Old projects also have details in their open header. */
export const Product = Schema.Struct({
  ...base,
  state: Schema.Literals(["draft", "closed"]),
  ask: DatedId,
  /** Identifies old drafts whose text also lives in the header. Omitted by the next answer. */
  round: Schema.optionalKey(Positive),
  /** The last close stays when the sheet becomes a draft again. Only old closes have a round. */
  closed: Schema.NullOr(Schema.Struct({ at: Time, words: Text, by: Schema.optionalKey(Text), round: Schema.optionalKey(Positive) }))
})
export type Product = typeof Product.Type

/** The one that says the path: what the target is built on. */
export const pathHeading = "Hacia dónde va"

export const productRecord = recordKind({
  kind: "product",
  path: only("product.md"),
  form: "markdown",
  header: Product,
  headings: [],
  rules: []
})
