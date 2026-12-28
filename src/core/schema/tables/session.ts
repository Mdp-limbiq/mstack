import { Schema } from "effect"
import { Address } from "../address.ts"
import { AccountId, ChangeName, Count, Effort, Sha256, TeamRole, Text, Time, Uuid } from "../ids.ts"
import { table, words } from "./table.ts"

// The unused role stays in the CHECK of all three 2.0.3 tables.
export const storedRoles = words(TeamRole).replace("'writer'", "'writer', 'swarm-lead'")

export const SessionWanted = Schema.Literals(["run", "stop"])
export type SessionWanted = typeof SessionWanted.Type
/** `waiting` is inside a tool of mstack, and does not count in the places of the account. */
export const SessionState = Schema.Literals(["starting", "idle", "busy", "waiting", "ended"])
export type SessionState = typeof SessionState.Type

/** What joins a role with its session. The conversation is in the log of dsh. */
export const sessionTable = table(
  "session",
  {
    id: Uuid,
    address: Address,
    role: TeamRole,
    change: Schema.NullOr(ChangeName),
    account: AccountId,
    model: Text,
    effort: Effort,
    workspace: Text,
    wanted: SessionWanted,
    state: SessionState,
    dsh_session: Schema.NullOr(Text),
    /** The exact text of its prompt. */
    brief_path: Schema.NullOr(Text),
    brief_sha256: Schema.NullOr(Sha256),
    turn: Count,
    tokens: Count,
    last_seen_at: Schema.NullOr(Time),
    end_reason: Schema.NullOr(Text)
  },
  `create table session (
    id text primary key not null,
    address text not null,
    role text not null check (role in (${storedRoles})),
    change text,
    account text not null,
    model text not null,
    effort text not null check (effort in (${words(Effort)})),
    workspace text not null,
    wanted text not null check (wanted in (${words(SessionWanted)})),
    state text not null check (state in (${words(SessionState)})),
    dsh_session text,
    brief_path text,
    brief_sha256 text,
    turn integer not null,
    tokens integer not null,
    last_seen_at text,
    end_reason text
  ) strict`,
  `create index session_address on session (address)`
)
export type SessionRow = typeof sessionTable.row.Type
