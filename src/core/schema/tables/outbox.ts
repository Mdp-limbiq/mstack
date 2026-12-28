import { Schema } from "effect"
import { Address, Sender } from "../address.ts"
import { Channel, Subject } from "../board.ts"
import { Sha256, Text, Time, Uuid } from "../ids.ts"
import { MessageKind, Wakes } from "../messages.ts"
import { table, words } from "./table.ts"

/** What has to be posted. What arrives from the board with no row here, or with another text, is not delivered. */
export const outboxTable = table(
  "outbox",
  {
    message: Uuid,
    channel: Channel,
    from_address: Sender,
    address: Address,
    copy_to: Schema.NullOr(Address),
    kind: MessageKind,
    subject: Subject,
    reply_to: Schema.NullOr(Uuid),
    wakes: Wakes,
    body_path: Text,
    body_sha256: Sha256,
    posted_at: Schema.NullOr(Time),
    bus_id: Schema.NullOr(Text)
  },
  `create table "outbox" (
    message text primary key not null,
    channel text not null,
    from_address text not null,
    address text not null,
    copy_to text,
    kind text not null,
    subject text not null,
    reply_to text,
    wakes text not null check (wakes in (${words(Wakes)})),
    body_path text not null,
    body_sha256 text not null,
    posted_at text,
    bus_id text
  ) strict`,
  `create index outbox_waiting on outbox (message) where bus_id is null`
)
export type OutboxRow = typeof outboxTable.row.Type
