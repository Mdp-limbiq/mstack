import { Schema } from "effect"
import { Text, Time, Uuid } from "../ids.ts"
import { InfraEventKind } from "../infra-events.ts"
import { json, table, words } from "./table.ts"

/** Something of production that somebody has to answer. One is not written twice while it is open. */
export const infraEventTable = table(
  "infra_event",
  {
    id: Uuid,
    kind: InfraEventKind,
    /** Of a trigger, `<stage>/<id>`. Else the credential, the release, the provider, the runbook or the record. */
    subject: Text,
    facts: json(Schema.Json),
    at: Time,
    answered_at: Schema.NullOr(Time),
    /** What was done about it. */
    did: Schema.NullOr(Schema.String)
  },
  `create table infra_event (
    id text primary key not null,
    kind text not null check (kind in (${words(InfraEventKind)})),
    subject text not null,
    facts text not null,
    at text not null,
    answered_at text,
    did text
  ) strict`,
  // The other ones have an id that is made of what they are, so the same one is never there twice
  `create unique index infra_event_open on infra_event (kind, subject) where answered_at is null and kind = 'trigger.near'`
)
export type InfraEventRow = typeof infraEventTable.row.Type
