import { Schema } from "effect"
import { AccountId, Count, Time } from "../ids.ts"
import { table, words } from "./table.ts"

export const AccountOpen = Schema.Literals(["open", "spent", "unknown"])
export type AccountOpen = typeof AccountOpen.Type

export const accountStateTable = table(
  "account_state",
  {
    account: AccountId,
    state: AccountOpen,
    /** How many sessions may be busy at once. */
    places: Count,
    resets_at: Schema.NullOr(Time),
    next_try_at: Schema.NullOr(Time),
    seen_at: Schema.NullOr(Time),
    /** Written by `account status --fresh`. */
    ask_at: Schema.NullOr(Time)
  },
  `create table account_state (
    account text primary key not null,
    state text not null check (state in (${words(AccountOpen)})),
    places integer not null,
    resets_at text,
    next_try_at text,
    seen_at text,
    ask_at text
  ) strict`
)
export type AccountStateRow = typeof accountStateTable.row.Type
