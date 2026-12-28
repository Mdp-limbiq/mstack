import { Schema } from "effect"
import { ExitCode } from "../errors.ts"
import { Amount, Sha256, Text, Time, Uuid } from "../ids.ts"
import { Fingerprint, Version } from "../telemetry.ts"
import { table } from "./table.ts"

/** One for each call of a program or a tool. The same table in the two stores. Kept 30 days. */
export const callTable = table(
  "call",
  {
    /** Of who calls, so that a repeated call gives the first result, or made when it gave none. */
    request_id: Uuid,
    program: Text,
    version: Version,
    input_hash: Sha256,
    exit_code: ExitCode,
    seconds: Amount,
    /** The row of `failure`, when it ended for something that nobody foresaw or with code 3. */
    failure: Schema.NullOr(Fingerprint),
    /** `null` in a call that nobody can repeat, because it had no id of its own. */
    output: Schema.NullOr(Schema.String),
    at: Time
  },
  `create table call (
    request_id text primary key not null,
    program text not null,
    version text not null,
    input_hash text not null,
    exit_code integer not null,
    seconds real not null,
    failure text,
    output text,
    at text not null
  ) strict`,
  `create index call_at on call (at)`
)
export type CallRow = typeof callTable.row.Type
