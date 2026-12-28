import { Schema } from "effect"
import { PortBase, Positive, ProjectName, Text, Time, Uuid } from "../ids.ts"
import { table, words } from "./table.ts"

/** `device`: a simulator made for one session. */
export const SlotPurpose = Schema.Literals(["session", "check", "device", "serve"])
export type SlotPurpose = typeof SlotPurpose.Type

/** What was admitted. One whose process no longer exists is free. */
export const slotTable = table(
  "slot",
  {
    id: Uuid,
    project: ProjectName,
    purpose: SlotPurpose,
    /** The memory that it reserves, in MiB. */
    weight: Positive,
    /** Of a check or a `serve`. */
    port_base: Schema.NullOr(PortBase),
    pid: Positive,
    pid_started_at: Text,
    at: Time
  },
  `create table slot (
    id text primary key not null,
    project text not null,
    purpose text not null check (purpose in (${words(SlotPurpose)})),
    weight integer not null,
    port_base integer unique check (port_base % 10 = 0),
    pid integer not null,
    pid_started_at text not null,
    at text not null
  ) strict`
)
export type SlotRow = typeof slotTable.row.Type
