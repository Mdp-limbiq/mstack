import { Schema } from "effect"
import { Time, Uuid } from "../ids.ts"
import { json, table, words } from "./table.ts"

export const IntentKind = Schema.Literals(["open", "abandon", "answer", "request", "account", "publish", "migrate", "product", "infrastructure", "release"])
export type IntentKind = typeof IntentKind.Type

/** Something that crosses from the store to git, a record or a process. Written before, closed after. */
export const intentTable = table(
  "intent",
  { id: Uuid, kind: IntentKind, subject: Schema.String, data: json(Schema.Json), at: Time, done_at: Schema.NullOr(Time) },
  `create table intent (
    id text primary key not null,
    kind text not null check (kind in (${words(IntentKind)})),
    subject text not null,
    data text not null,
    at text not null,
    done_at text
  ) strict`,
  `create index intent_open on intent (at) where done_at is null`
)
export type IntentRow = typeof intentTable.row.Type
