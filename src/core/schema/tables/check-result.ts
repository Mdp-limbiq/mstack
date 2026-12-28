import { Schema } from "effect"
import { Actor } from "../address.ts"
import { Amount, Positive, Suite, Text, Time, TreeKey } from "../ids.ts"
import { table, words } from "./table.ts"

export const CheckState = Schema.Literals(["running", "passed", "failed", "interrupted"])
export type CheckState = typeof CheckState.Type

/** `unstable` is a failure followed by a pass on one key: a query. */
export const checkResultTable = table(
  "check_result",
  {
    tree_key: TreeKey,
    suite: Suite,
    attempt: Positive,
    asked_by: Actor,
    state: CheckState,
    exit_code: Schema.NullOr(Schema.Int),
    log_path: Schema.NullOr(Text),
    seconds: Schema.NullOr(Amount),
    started_at: Time,
    ended_at: Schema.NullOr(Time)
  },
  `create table check_result (
    tree_key text not null,
    suite text not null check (suite in (${words(Suite)})),
    attempt integer not null,
    asked_by text not null,
    state text not null check (state in (${words(CheckState)})),
    exit_code integer,
    log_path text,
    seconds real,
    started_at text not null,
    ended_at text,
    primary key (tree_key, suite, attempt)
  ) strict`
)
export type CheckResultRow = typeof checkResultTable.row.Type
