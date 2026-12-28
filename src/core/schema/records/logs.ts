import { Result, Schema } from "effect"
import { Actor } from "../address.ts"
import { decodeWith, parseRows, printRow } from "../codec.ts"
import type { Refused } from "../errors.ts"
import { Text, Time } from "../ids.ts"

// The files of rows. The first line names the columns, and a row is only ever added at the end.

export const readRows =
  <S extends Schema.Codec<unknown, unknown>>(row: S, columns: ReadonlyArray<string>) =>
  (text: string): Result.Result<ReadonlyArray<S["Type"]>, Refused> =>
    Result.flatMap(parseRows(columns, text), (rows) => Result.all(rows.map(decodeWith(row, "rows-schema"))))

export const DecisionLogRow = Schema.Struct({
  at: Time,
  actor: Actor,
  subject: Text,
  decision: Text,
  why: Schema.String,
  evidence: Schema.String
})
export type DecisionLogRow = typeof DecisionLogRow.Type

export const decisionLogPath = "decision-log.tsv"
export const decisionLogColumns = ["at", "actor", "subject", "decision", "why", "evidence"] as const satisfies ReadonlyArray<keyof DecisionLogRow>
export const readDecisionLog = readRows(DecisionLogRow, decisionLogColumns)
export const printDecisionLogRow = (row: DecisionLogRow) => printRow(decisionLogColumns, row)

/** The changes of the old system. Their names are as they were, and none is used again. */
const OldChangeRow = Schema.Struct({
  name: Text,
  item: Schema.String,
  outcome: Text,
  date: Schema.String,
  commit: Schema.String,
  reason: Schema.String
})
type OldChangeRow = typeof OldChangeRow.Type

export const oldChangesPath = "changes-v1.tsv"
const oldChangesColumns = ["name", "item", "outcome", "date", "commit", "reason"] as const satisfies ReadonlyArray<keyof OldChangeRow>
export const readOldChanges = readRows(OldChangeRow, oldChangesColumns)
