import { Schema } from "effect"
import { Address } from "../address.ts"
import { BatchId, ChangeKind, ChangeName, Commit, DatedId, ItemId, Line, Positive, Text, Time } from "../ids.ts"
import { when } from "../rule.ts"
import { Touches } from "./backlog.ts"
import { base, oneOfMany, recordKind, retiredField } from "./record.ts"

export const Change = Schema.Struct({
  ...base,
  name: ChangeName,
  item: Schema.NullOr(ItemId),
  line: Line,
  kind: ChangeKind,
  /** Left out, it is `writer/<name>`. It is here for the CTO or the documenter that writes it itself. */
  writer: Schema.optionalKey(Address),
  replaces: Schema.NullOr(ChangeName),
  goal: Text,
  left_out: Schema.optionalKey(Text),
  proof: Schema.optionalKey(Text),
  touches: Touches,
  after: Schema.Array(ChangeName),
  architecture: Schema.NullOr(DatedId),
  /** The reason, when it touches `danger` and has no architecture. */
  no_architecture: Schema.NullOr(Text),
  no_product: retiredField,
  opened: Schema.Struct({ at: Time, by: Schema.Union([Address, Schema.Literal("supervisor")]), base: Commit }),
  outcome: Schema.Literals(["open", "merged", "abandoned"]),
  merged: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        at: Time,
        commit: Commit,
        reviewed_commit: Commit,
        rounds: Positive,
        batch: Schema.NullOr(BatchId)
      })
    )
  ),
  abandoned: Schema.optionalKey(Schema.NullOr(Schema.Struct({ at: Time, by: Address, reason: Text })))
})
export type Change = typeof Change.Type

export const changeRecord = recordKind({
  kind: "change",
  path: oneOfMany("changes"),
  form: "markdown",
  header: Change,
  headings: [],
  rules: [
    {
      id: "change-item",
      satisfy: "Name the item that it does. Only the kind `document` has none",
      broken: ({ header }) => when((header.item === null) !== (header.kind === "document"), `the kind is \`${header.kind}\` and the item is ${header.item ?? "null"}`)
    },
    {
      id: "change-outcome",
      satisfy: "`merged` has its commits, `abandoned` its reason, and `open` neither",
      broken: ({ header }) =>
        when(
          (header.outcome === "merged") !== ((header.merged ?? null) !== null) || (header.outcome === "abandoned") !== ((header.abandoned ?? null) !== null),
          `the outcome is \`${header.outcome}\` and what is written does not go with it`
        )
    }
  ]
})
