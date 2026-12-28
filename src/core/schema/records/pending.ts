import { Schema } from "effect"
import { Address, Sender } from "../address.ts"
import { ChangeName, DatedId, Subject, Text, Time } from "../ids.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

/** The kind is part of the name because a request and an architecture can have the same id. */
export const PendingAbout = Subject.pipe(Schema.check(Schema.makeFilter((text) => {
  const [kind, name, ...rest] = text.split("/")
  return rest.length === 0 && (kind === "change" ? Schema.is(ChangeName)(name)
    : (kind === "request" || kind === "architecture") && Schema.is(DatedId)(name))
}, { expected: "change/<name>, request/<id> or architecture/<id>" })))

export const Pending = Schema.Struct({
  ...base,
  given_by: Sender,
  given_at: Time,
  holder: Address,
  /** When an operator's address ends, the last runbook naming its CTO is already gone. */
  runbook_cto: Schema.optionalKey(Address),
  about: Schema.NullOr(PendingAbout),
  by: Schema.NullOr(Time),
  state: Schema.Literals(["open", "done", "dropped"]),
  /** Only a drop for a missing holder leaves a notice to recover from the record. */
  ended_to: Schema.optionalKey(Address),
  closed: Schema.NullOr(Schema.Struct({ at: Time, by: Sender, line: Text }))
})
export type Pending = typeof Pending.Type

export const pendingRecord = recordKind({ kind: "pending", path: oneOfMany("pending"), form: "markdown", header: Pending, headings: [], rules: [] })
