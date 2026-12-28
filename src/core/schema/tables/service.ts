import { Schema } from "effect"
import { Positive, Text, Time } from "../ids.ts"
import { table, words } from "./table.ts"

export const ServiceName = Schema.Literals(["bus", "dsh"])
export type ServiceName = typeof ServiceName.Type

/** The plugin of mstack writes `seen_at` every ten seconds. The port is chosen once, and stays when the process ends. */
export const serviceTable = table(
  "service",
  { name: ServiceName, port: Schema.NullOr(Positive), pid: Schema.NullOr(Positive), pid_started_at: Schema.NullOr(Text), seen_at: Schema.NullOr(Time) },
  `create table service (
    name text primary key not null check (name in (${words(ServiceName)})),
    port integer,
    pid integer,
    pid_started_at text,
    seen_at text
  ) strict`
)
export type ServiceRow = typeof serviceTable.row.Type
