import { Schema } from "effect"
import { AccountId, ProjectName, Text, Time } from "../ids.ts"
import { table, YesNo } from "./table.ts"

/** Each project tells its owner once. The first reading names the notice even if the supervisor stops halfway. */
export const accountLowTable = table(
  "account_low",
  { project: ProjectName, account: AccountId, window: Text, resets_at: Schema.NullOr(Time), read_at: Time, sent: YesNo },
  `create table account_low (
    project text not null,
    account text not null,
    window text not null,
    resets_at text,
    read_at text not null,
    sent integer not null check (sent in (0, 1)),
    primary key (project, account, window)
  ) strict`
)
export type AccountLowRow = typeof accountLowTable.row.Type
