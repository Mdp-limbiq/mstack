import { Schema } from "effect"
import { ChangeName, Commit, Positive, Sha256, Text, Time, TreeKey } from "../ids.ts"
import { json, table } from "./table.ts"

/** Why the full checks could not make the merged tree. */
export const SubmissionConflict = Schema.Struct({ base: Commit, files: Schema.NonEmptyArray(Text) })
export type SubmissionConflict = typeof SubmissionConflict.Type

/** One row for each `submit`. */
export const submissionTable = table(
  "submission",
  {
    change: ChangeName,
    number: Positive,
    commit: Commit,
    tree: Commit,
    /** `null` in a project with no quick checks. */
    quick_key: Schema.NullOr(TreeKey),
    /** `null` until the run takes its base. */
    full_key: Schema.NullOr(TreeKey),
    conflict: Schema.NullOr(json(SubmissionConflict)),
    /** A text of `keepText`: the YAML of a `Report`. */
    report_path: Text,
    report_sha256: Sha256,
    at: Time
  },
  `create table submission (
    change text not null,
    number integer not null,
    "commit" text not null,
    tree text not null,
    quick_key text,
    full_key text,
    conflict text,
    report_path text not null,
    report_sha256 text not null,
    at text not null,
    primary key (change, number)
  ) strict`
)
export type SubmissionRow = typeof submissionTable.row.Type
