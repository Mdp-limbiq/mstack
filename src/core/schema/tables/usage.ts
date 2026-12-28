import { Schema } from "effect"
import { AccountId, ChangeName, Count, TeamRole, Text, Time, Uuid } from "../ids.ts"
import { storedRoles } from "./session.ts"
import { table, words } from "./table.ts"

/** `turn`: the requests of the session itself. The others are of its scouts, of the summaries of its conversation and of its searches of the web. */
export const UsePurpose = Schema.Literals(["turn", "scout", "summary", "search"])
export type UsePurpose = typeof UsePurpose.Type

/** For `account report`. What a session used in a turn, one row for each purpose. The row `turn` is written when the turn ends, and `at` is when. */
export const usageTable = table(
  "usage",
  {
    session: Uuid,
    turn: Count,
    purpose: UsePurpose,
    account: AccountId,
    model: Text,
    // Keep the cost of any old writer usage in account totals.
    role: Schema.Union([TeamRole, Schema.Literal("swarm-lead").transform("writer")]),
    change: Schema.NullOr(ChangeName),
    /** What was neither read from the cache nor written in it. */
    tokens_in: Count,
    tokens_cached: Count,
    tokens_written: Count,
    tokens_out: Count,
    /** The ones that its provider charges, or would charge with a key. */
    searches: Count,
    at: Time
  },
  `create table usage (
    session text not null,
    turn integer not null,
    purpose text not null check (purpose in (${words(UsePurpose)})),
    account text not null,
    model text not null,
    role text not null check (role in (${storedRoles})),
    change text,
    tokens_in integer not null,
    tokens_cached integer not null,
    tokens_written integer not null,
    tokens_out integer not null,
    searches integer not null,
    at text not null,
    primary key (session, turn, purpose)
  ) strict`
)
export type UsageRow = typeof usageTable.row.Type
