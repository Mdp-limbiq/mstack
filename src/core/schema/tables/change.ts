import { Schema } from "effect"
import { Address } from "../address.ts"
import { ChangeKind, ChangeName, Commit, ItemId, Line, Time } from "../ids.ts"
import { Touches } from "../records/backlog.ts"
import { json, table, words, YesNo } from "./table.ts"

// The unused joined state stays in the CHECK for 2.0.3 stores.
export const ChangeState = Schema.Literals(["opening", "open", "merged", "joined", "abandoned"])
export type ChangeState = typeof ChangeState.Type

/** A copy of the record, for joins. */
export const changeTable = table(
  "change",
  {
    name: ChangeName,
    item: Schema.NullOr(ItemId),
    line: Line,
    kind: ChangeKind,
    /** `writer/<name>`, or who writes it itself. */
    writer: Address,
    opened_base: Commit,
    // Unused on new changes. The 2.0.3 table requires both columns and a non-null swarm.
    into: Schema.NullOr(ChangeName),
    swarm: YesNo,
    state: ChangeState,
    touches: json(Touches),
    opened_at: Time,
    /** When it was merged or abandoned. */
    ended_at: Schema.NullOr(Time)
  },
  `create table change (
    name text primary key not null,
    item text,
    line text not null,
    kind text not null check (kind in (${words(ChangeKind)})),
    writer text not null,
    opened_base text not null,
    "into" text,
    swarm integer not null check (swarm in (0, 1)),
    state text not null check (state in (${words(ChangeState)})),
    touches text not null,
    opened_at text not null,
    ended_at text
  ) strict`,
  `create index change_state on change (state)`
)
export type ChangeRow = typeof changeTable.row.Type
