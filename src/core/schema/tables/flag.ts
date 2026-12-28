import { Schema } from "effect"
import { Actor } from "../address.ts"
import { Subject } from "../board.ts"
import { Sha256, Text, Time, Uuid } from "../ids.ts"
import { table, words } from "./table.ts"

export const FlagState = Schema.Literals(["open", "settled"])
export type FlagState = typeof FlagState.Type

/** What a check found and a role has to settle. */
export const flagTable = table(
  "flag",
  { id: Uuid, subject: Subject, text_path: Text, text_sha256: Sha256, state: FlagState, settled_by: Schema.NullOr(Actor), at: Time },
  `create table flag (
    id text primary key not null,
    subject text not null,
    text_path text not null,
    text_sha256 text not null,
    state text not null check (state in (${words(FlagState)})),
    settled_by text,
    at text not null
  ) strict`
)
export type FlagRow = typeof flagTable.row.Type
