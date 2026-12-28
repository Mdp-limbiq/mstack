import { Schema } from "effect"
import { Actor } from "../address.ts"
import { ChangeName, Commit, PortBase, Positive, Text, Time } from "../ids.ts"
import { table, words, YesNo } from "./table.ts"

/** The clone of the change, or one of the two folders of its reviewer. */
export const ServeSide = Schema.Literals(["change", "branch", "base"])
export type ServeSide = typeof ServeSide.Type
export const ServeState = Schema.Literals(["wanted", "starting", "ready", "failed", "stopping", "stopped"])
export type ServeState = typeof ServeState.Type

/** The product of a change, running. The program writes only `wanted` and `stopping`; the supervisor does it and writes the rest. */
export const serveTable = table(
  "serve",
  {
    change: ChangeName,
    side: ServeSide,
    state: ServeState,
    commit: Schema.NullOr(Commit),
    /** Whether the folder had something without a commit when it started. */
    unsaved: Schema.NullOr(YesNo),
    port_base: Schema.NullOr(PortBase),
    pid: Schema.NullOr(Positive),
    pid_started_at: Schema.NullOr(Text),
    log_path: Schema.NullOr(Text),
    asked_by: Actor,
    asked_at: Time,
    ready_at: Schema.NullOr(Time),
    ended_at: Schema.NullOr(Time),
    end_reason: Schema.NullOr(Text)
  },
  `create table serve (
    change text not null,
    side text not null check (side in (${words(ServeSide)})),
    state text not null check (state in (${words(ServeState)})),
    "commit" text,
    unsaved integer check (unsaved in (0, 1)),
    port_base integer,
    pid integer,
    pid_started_at text,
    log_path text,
    asked_by text not null,
    asked_at text not null,
    ready_at text,
    ended_at text,
    end_reason text,
    primary key (change, side)
  ) strict`
)
export type ServeRow = typeof serveTable.row.Type
