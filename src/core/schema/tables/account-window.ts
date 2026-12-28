import { Schema } from "effect"
import { AccountId, Percent, Positive, Text, Time } from "../ids.ts"
import { table } from "./table.ts"

/** What was read of what is left, one row for each window. What could not be read is `null`, with its error. */
export const accountWindowTable = table(
  "account_window",
  {
    account: AccountId,
    /** Such as `5 h`, `week`, `month` or `balance`. */
    window: Text,
    minutes: Schema.NullOr(Positive),
    used_percent: Schema.NullOr(Percent),
    amount: Schema.NullOr(Schema.Finite),
    currency: Schema.NullOr(Text),
    resets_at: Schema.NullOr(Time),
    read_at: Schema.NullOr(Time),
    /** The name of a reader, or `counted`. */
    source: Text,
    error: Schema.NullOr(Text)
  },
  `create table account_window (
    account text not null,
    window text not null,
    minutes integer,
    used_percent real,
    amount real,
    currency text,
    resets_at text,
    read_at text,
    source text not null,
    error text,
    primary key (account, window)
  ) strict`
)
export type AccountWindowRow = typeof accountWindowTable.row.Type
