import { Schema } from "effect"
import { Positive, ProjectName, Text, Time } from "../ids.ts"
import { table } from "./table.ts"

/** Written by the notifier. `inbox` sets `taken_at`, on the owner's computer. */
export const wakeTable = table(
  "wake",
  { project: ProjectName, chat: Text, event_seq: Positive, at: Time, taken_at: Schema.NullOr(Time) },
  `create table wake (
    project text not null,
    chat text not null,
    event_seq integer not null,
    at text not null,
    taken_at text,
    primary key (project, chat, event_seq)
  ) strict`
)
export type WakeRow = typeof wakeTable.row.Type
