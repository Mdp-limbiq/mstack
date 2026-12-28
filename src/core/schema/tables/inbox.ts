import { Schema } from "effect"
import { Address, Sender } from "../address.ts"
import { Subject } from "../board.ts"
import { Count, Sha256, Text, Time, Uuid } from "../ids.ts"
import { MessageKind, Wakes } from "../messages.ts"
import { table, words } from "./table.ts"

export const InboxState = Schema.Literals(["waiting", "given", "done", "dropped"])
export type InboxState = typeof InboxState.Type

/** What arrived from the bus. A message with a copy has two rows, one for each address, and the one of the copy does not wake. */
export const inboxTable = table(
  "inbox",
  {
    message: Uuid,
    address: Address,
    kind: MessageKind,
    subject: Subject,
    from_address: Sender,
    reply_to: Schema.NullOr(Uuid),
    wakes: Wakes,
    state: InboxState,
    /** The session. */
    given_to: Schema.NullOr(Uuid),
    attempts: Count,
    body_path: Text,
    body_sha256: Sha256,
    at: Time
  },
  `create table "inbox" (
    message text not null,
    address text not null,
    kind text not null,
    subject text not null,
    from_address text not null,
    reply_to text,
    wakes text not null check (wakes in (${words(Wakes)})),
    state text not null check (state in (${words(InboxState)})),
    given_to text,
    attempts integer not null,
    body_path text not null,
    body_sha256 text not null,
    at text not null,
    primary key (message, address)
  ) strict`,
  `create index inbox_waiting on inbox (address, state)`
)
export type InboxRow = typeof inboxTable.row.Type
