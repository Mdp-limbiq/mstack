import { Schema } from "effect"
import { Actor } from "../address.ts"
import { EventKind } from "../events.ts"
import { Positive, Time } from "../ids.ts"
import { json, table } from "./table.ts"

/** Append only. */
export const eventTable = table(
  "event",
  { seq: Positive, at: Time, actor: Actor, kind: EventKind, subject: Schema.String, data: json(Schema.Json) },
  `create table event (
    seq integer primary key autoincrement,
    at text not null,
    actor text not null,
    kind text not null,
    subject text not null,
    data text not null
  ) strict`,
  `create index event_subject on event (subject, seq)`
)
export type EventRow = typeof eventTable.row.Type
