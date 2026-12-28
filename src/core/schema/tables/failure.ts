import { Positive, Text, Time } from "../ids.ts"
import { FailureClass, Fingerprint, Frames, Version } from "../telemetry.ts"
import { json, table, words } from "./table.ts"

/** What broke in the code of mstack, with no text. The same table in the two stores. */
export const failureTable = table(
  "failure",
  { fingerprint: Fingerprint, program: Text, version: Version, class: FailureClass, frames: json(Frames), first_at: Time, last_at: Time, count: Positive },
  `create table failure (
    fingerprint text primary key not null,
    program text not null,
    version text not null,
    class text not null check (class in (${words(FailureClass)})),
    frames text not null,
    first_at text not null,
    last_at text not null,
    count integer not null
  ) strict`
)
export type FailureRow = typeof failureTable.row.Type
