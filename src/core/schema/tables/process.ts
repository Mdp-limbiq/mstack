import { Schema } from "effect"
import { Positive, Text, Uuid } from "../ids.ts"
import { table, words } from "./table.ts"

export const ProcessPurpose = Schema.Literals(["dsh", "bus", "check", "serve"])
export type ProcessPurpose = typeof ProcessPurpose.Type
/** `starting` is written before the process is there, so it has no pid. */
export const ProcessState = Schema.Literals(["starting", "running", "ended"])
export type ProcessState = typeof ProcessState.Type

/** What mstack starts itself. A restart finds with it what is left. */
export const processTable = table(
  "process",
  {
    id: Uuid,
    purpose: ProcessPurpose,
    session: Schema.NullOr(Uuid),
    /** The value of `MSTACK_SESSION` in its environment. */
    marker: Text,
    pid: Schema.NullOr(Positive),
    /** As the system gives it, compared only for being equal. */
    pid_started_at: Schema.NullOr(Text),
    group: Schema.NullOr(Positive),
    state: ProcessState
  },
  `create table process (
    id text primary key not null,
    purpose text not null check (purpose in (${words(ProcessPurpose)})),
    session text,
    marker text not null,
    pid integer,
    pid_started_at text,
    "group" integer,
    state text not null check (state in (${words(ProcessState)}))
  ) strict`
)
export type ProcessRow = typeof processTable.row.Type
