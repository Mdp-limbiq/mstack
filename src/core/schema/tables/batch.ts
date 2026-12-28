import { Schema } from "effect"
import { BatchId, Commit, Time } from "../ids.ts"
import { table, words } from "./table.ts"

export const BatchState = Schema.Literals(["building", "checking", "publishing", "merged", "one_by_one", "failed"])
export type BatchState = typeof BatchState.Type

/** The tip is `null` while the chain is being built. */
export const batchTable = table(
  "batch",
  { id: BatchId, base_commit: Commit, tip_commit: Schema.NullOr(Commit), tip_tree: Schema.NullOr(Commit), state: BatchState, at: Time },
  `create table batch (
    id text primary key not null,
    base_commit text not null,
    tip_commit text,
    tip_tree text,
    state text not null check (state in (${words(BatchState)})),
    at text not null
  ) strict`
)
export type BatchRow = typeof batchTable.row.Type
