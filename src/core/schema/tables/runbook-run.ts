import { Schema } from "effect"
import { Sha256, Slug, Text, Time, Uuid } from "../ids.ts"
import { table, words } from "./table.ts"

export const RunbookRunState = Schema.Literals(["due", "running", "done", "stopped"])
export type RunbookRunState = typeof RunbookRunState.Type

/** One row for each time that a runbook had to run. */
export const runbookRunTable = table(
  "runbook_run",
  {
    runbook: Slug,
    due_at: Time,
    session: Schema.NullOr(Uuid),
    state: RunbookRunState,
    report_path: Schema.NullOr(Text),
    report_sha256: Schema.NullOr(Sha256),
    at: Time
  },
  `create table runbook_run (
    runbook text not null,
    due_at text not null,
    session text,
    state text not null check (state in (${words(RunbookRunState)})),
    report_path text,
    report_sha256 text,
    at text not null,
    primary key (runbook, due_at)
  ) strict`
)
export type RunbookRunRow = typeof runbookRunTable.row.Type
