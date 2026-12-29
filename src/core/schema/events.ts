import { Schema } from "effect"
import { Address, Sender } from "./address.ts"
import { DutyId, WaitsFor } from "./duties.ts"
import { AccountId, Amount, BatchId, ChangeName, Commit, Count, DatedId, Effort, ItemId, Percent, PoolId, Positive, ProviderId, Role, Sha256, Suite, TeamRole, Text, Time, TreeKey, Uuid } from "./ids.ts"
import { messageKindNames } from "./messages.ts"
import type { MessageKind } from "./messages.ts"
import { ServeSide } from "./tables/serve.ts"

// What happened. The event of a message has the kind of the message. The others are of a family, `<family>.<what>`, or one
// of a few with an exact name, because no message says them.

export type EventFamily = "session" | "check" | "batch" | "account" | "service" | "message" | "serve"
const exactKinds = ["change.opened", "change.submitted", "change.approved", "duty.waited", "request.accepted"] as const
export type EventKind = MessageKind | (typeof exactKinds)[number] | `${EventFamily}.${string}`

const named: ReadonlyArray<string> = [...messageKindNames, ...exactKinds]

const family = /^(session|check|batch|account|service|message|serve)\.[a-z]+(-[a-z]+)*$/
const isEventKind = (kind: string): kind is EventKind => family.test(kind) || named.includes(kind)

/** A family is open: a new event of it needs no change here, and gets a schema below when somebody else reads its data. */
export const EventKind = Schema.String.pipe(Schema.refine(isEventKind, { expected: "a kind of message, or an event such as session.started" }))

/** The data of the events that more than one piece reads. The event of a message has its id. */
export const eventData = {
  "change.opened": Schema.Struct({ change: ChangeName, by: Sender }),
  "change.submitted": Schema.Struct({ change: ChangeName, submission: Positive, commit: Commit }),
  "change.approved": Schema.Struct({ change: ChangeName, commit: Commit, by: Sender }),
  /** Written when the wait ends, and not when it starts. */
  "duty.waited": Schema.Struct({ duty: DutyId, role: TeamRole, waits_for: WaitsFor, seconds: Amount }),
  "request.accepted": Schema.Struct({ request: DatedId }),
  "session.started": Schema.Struct({ session: Uuid, address: Address, role: Role, model: Text, effort: Effort, account: AccountId, prompt_hash: Sha256 }),
  /** dsh has it again, with its conversation. Written before, so that one that takes dsh down with it is found. */
  "session.resumed": Schema.Struct({ session: Uuid, address: Address }),
  /** dsh ended less than a minute after it came back. */
  "session.fell": Schema.Struct({ session: Uuid, address: Address }),
  "session.turn-started": Schema.Struct({ session: Uuid, address: Address, turn: Count }),
  "session.ended": Schema.Struct({ session: Uuid, address: Address, reason: Text }),
  /** Each time that a hook adds text to the session of a role. The brief is not counted. */
  "session.words-added": Schema.Struct({ session: Uuid, words: Count }),
  "check.started": Schema.Struct({ tree_key: TreeKey, suite: Suite, attempt: Count }),
  "check.ended": Schema.Struct({ tree_key: TreeKey, suite: Suite, attempt: Count, state: Schema.Literals(["passed", "failed", "interrupted"]), seconds: Schema.Finite }),
  /** Of the runs of the week that ended, in seconds. `null` with none. */
  "check.week": Schema.Struct({ full_p90: Schema.NullOr(Amount), quick_p90: Schema.NullOr(Amount) }),
  "batch.built": Schema.Struct({ batch: BatchId, changes: Schema.Array(ChangeName) }),
  "batch.published": Schema.Struct({ batch: BatchId, from: Commit, to: Commit, items: Schema.Array(ItemId) }),
  "batch.failed": Schema.Struct({ batch: BatchId, changes: Schema.Array(ChangeName) }),
  "account.used": Schema.Struct({ provider: ProviderId, account: AccountId, before: Schema.NullOr(AccountId), words: Schema.NullOr(Text), pool: Schema.optionalKey(PoolId) }),
  "account.low": Schema.Struct({ account: AccountId, window: Text, left_percent: Percent, resets_at: Schema.NullOr(Time) }),
  "account.spent": Schema.Struct({ account: AccountId, code: Schema.NullOr(Text) }),
  "account.open": Schema.Struct({ account: AccountId }),
  "service.started": Schema.Struct({ name: Text }),
  "service.stopped": Schema.Struct({ name: Text, reason: Text }),
  /** The team works for nobody because it was asked with `supervise --pause` or `--stop`. */
  "service.paused": Schema.Struct({ name: Text }),
  "service.resumed": Schema.Struct({ name: Text }),
  /** `peak_mib` is null when it ended before it was measured. */
  "serve.ended": Schema.Struct({ change: ChangeName, side: ServeSide, seconds: Amount, peak_mib: Schema.NullOr(Positive) }),
  "message.dropped": Schema.Struct({ message: Uuid, address: Address, reason: Text })
} as const satisfies Partial<Record<EventKind, Schema.Codec<unknown, unknown>>>

export const MessageEvent = Schema.Struct({ message: Uuid })

export type EventData = { readonly [K in keyof typeof eventData]: (typeof eventData)[K]["Type"] }
