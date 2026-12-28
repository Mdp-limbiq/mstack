import { Schema } from "effect"
import { ProjectName, Text, Time, Uuid } from "../ids.ts"
import { json, table } from "./table.ts"

/** Commands for a server that could not be sent. */
export const pendingTable = table(
  "pending",
  {
    project: ProjectName,
    request_id: Uuid,
    program: Text,
    arguments: json(Schema.Array(Schema.String)),
    input_path: Schema.NullOr(Text),
    at: Time,
    tried_at: Schema.NullOr(Time)
  },
  `create table pending (
    project text not null,
    request_id text primary key not null,
    program text not null,
    arguments text not null,
    input_path text,
    at text not null,
    tried_at text
  ) strict`
)
export type PendingRow = typeof pendingTable.row.Type
