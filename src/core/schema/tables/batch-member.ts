import { Schema } from "effect"
import { BatchId, ChangeName, Commit, Positive } from "../ids.ts"
import { table, words } from "./table.ts"

export const BatchResult = Schema.Literals(["waiting", "merged", "conflict", "failed", "put_back"])
export type BatchResult = typeof BatchResult.Type

export const batchMemberTable = table(
  "batch_member",
  {
    batch: BatchId,
    position: Positive,
    change: ChangeName,
    /** The one that went in. Without it, a change that was given back cannot be told from one that was submitted again. */
    submission: Positive,
    link_commit: Schema.NullOr(Commit),
    result: BatchResult
  },
  `create table batch_member (
    batch text not null,
    position integer not null,
    change text not null,
    submission integer not null,
    link_commit text,
    result text not null check (result in (${words(BatchResult)})),
    primary key (batch, position)
  ) strict`,
  `create index batch_member_change on batch_member (change)`
)
export type BatchMemberRow = typeof batchMemberTable.row.Type
