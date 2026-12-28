import { Context, Schema } from "effect"
import type { Duration, Effect, Scope, Stream } from "effect"
import type { Address, Sender } from "../schema/address.ts"
import type { Refused, Unavailable } from "../schema/errors.ts"
import type { EventData, EventKind } from "../schema/events.ts"
import type { ChangeName, Sha256, Time, Uuid } from "../schema/ids.ts"
import type { MessageBody, MessageKind } from "../schema/messages.ts"
import type { IntentKind, machineTables, OutboxRow, projectTables } from "../schema/tables/index.ts"
import type { AlreadyKept, KeptCall } from "./call-log.ts"
import type { FileFailed } from "./platform.ts"

// What is running, waiting or in flight. All of it is implemented by A2, `src/core/state`, the only code with SQL.
// A piece that needs a query that is not here writes it over `rows` in its own folder.

type Tables = Readonly<Record<string, { readonly row: { readonly Type: object } }>>
export type RowOf<T extends Tables, N extends keyof T> = T[N]["row"]["Type"]

/** Every column that is named has to match. `in` with an empty list matches nothing. */
export type Where<Row> = {
  readonly [K in keyof Row]?:
    | Row[K]
    | { readonly in: ReadonlyArray<Row[K]> }
    | { readonly not: Row[K] }
    | { readonly after: NonNullable<Row[K]> }
    | { readonly before: NonNullable<Row[K]> }
}

export interface Choose<Row> {
  /** `-at` is newest first. */
  readonly order?: ReadonlyArray<(keyof Row & string) | `-${keyof Row & string}`>
  readonly limit?: number
}

export interface Reads<T extends Tables> {
  /** With no `order` they come in any order, and so do the ones that are equal in it. Whoever needs one says which. */
  readonly rows: <N extends keyof T & string>(
    table: N,
    where?: Where<RowOf<T, N>>,
    choose?: Choose<RowOf<T, N>>
  ) => Effect.Effect<ReadonlyArray<RowOf<T, N>>, Unavailable>
  /** The first one, or undefined. With no `order`, any of the ones that match. */
  readonly row: <N extends keyof T & string>(
    table: N,
    where: Where<RowOf<T, N>>,
    choose?: Choose<RowOf<T, N>>
  ) => Effect.Effect<RowOf<T, N> | undefined, Unavailable>
}

export interface Writes<T extends Tables> extends Reads<T> {
  /** The hour of this transaction. All its rows say the same. */
  readonly at: Time
  /** Fails if its key is there. */
  readonly insert: <N extends keyof T & string>(table: N, row: RowOf<T, N>) => Effect.Effect<void, Unavailable>
  /** In place of the one with the same key, if there is one. */
  readonly put: <N extends keyof T & string>(table: N, row: RowOf<T, N>) => Effect.Effect<void, Unavailable>
  /** Gives how many rows changed. */
  readonly update: <N extends keyof T & string>(
    table: N,
    where: Where<RowOf<T, N>>,
    values: Partial<RowOf<T, N>>
  ) => Effect.Effect<number, Unavailable>
  readonly remove: <N extends keyof T & string>(table: N, where: Where<RowOf<T, N>>) => Effect.Effect<number, Unavailable>
}

/** Another one has it, and it has not expired. */
export class LeaseTaken extends Schema.TaggedError<LeaseTaken>()("LeaseTaken", {
  name: Schema.String,
  holder: Schema.String,
  until: Schema.String
}) {
  override get message() {
    return `${this.holder} has the lease \`${this.name}\` until ${this.until}`
  }
}

export interface Held {
  /**
   * Never ends while it is held, and fails as soon as it is not: this program was stopped for longer than the lease
   * lasts, and another one took it. Race the work with it. It is not taken back.
   */
  readonly lost: Effect.Effect<never, LeaseTaken>
}

/** What the two stores have in common. */
export interface StoreOf<T extends Tables, W extends Writes<T>> extends Reads<T> {
  /**
   * All of it or nothing: `BEGIN IMMEDIATE`, and a failure or an interruption undoes it. Nothing in `body` waits, runs a
   * program or reads git. Read first, then open it, and look again at the facts that were used. One inside another fails.
   */
  readonly transaction: <A, E, R>(body: (tx: W) => Effect.Effect<A, E, R>) => Effect.Effect<A, E | Unavailable, R>
  /** Looks now and after each change that anybody makes, until it finds something. Fails inside a transaction. */
  readonly waitFor: <A, E, R>(look: Effect.Effect<A | undefined, E, R>) => Effect.Effect<A, E | Unavailable, R>
  /** One now, and one after each change. Several changes together may be one. Fails inside a transaction. */
  readonly changes: Stream.Stream<void, Unavailable>
  /** Takes it, renews it, and lets it go when the scope closes. An expired one is free. */
  readonly lease: (name: string, lasts: Duration.Input) => Effect.Effect<Held, LeaseTaken | Unavailable, Scope.Scope>
  /** A copy as it is now, while others go on writing. Fails inside a transaction. */
  readonly backup: (path: string) => Effect.Effect<void, Unavailable>
}

// ---------------------------------------------------------------- the store of a project

/** A large text: a file of `.mstack/state/`, named by its hash. */
export interface KeptText {
  readonly path: string
  readonly sha256: Sha256
}

/** A message that travels. Its hour, its file, whether it wakes and its channel come out of the rest. */
export type NewMessage = { readonly [K in MessageKind]: NewMessageOf<K> }[MessageKind]
export interface NewMessageOf<K extends MessageKind> {
  readonly kind: K
  readonly from: Sender
  readonly to: Address
  readonly copy_to?: Address
  /** A change, item, decision, request, flag or line. */
  readonly subject: string
  readonly body: MessageBody<K>
  readonly reply_to?: Uuid
  /** Its conversation is read in the channel of the change. Without it, `project`, or `owner` when one end is the controller. */
  readonly change?: ChangeName
  /** Only for the message of a duty, `dutyMessageId`. If it is there already, nothing is written. */
  readonly id?: Uuid
}

export interface NewEvent<K extends EventKind = EventKind> {
  /** An address, or the name of a program. */
  readonly actor: string
  readonly kind: K
  readonly subject: string
  readonly data: K extends keyof EventData ? EventData[K] : Schema.Json
}

export type ProjectTables = typeof projectTables

export interface ProjectWrites extends Writes<ProjectTables> {
  /** Its `seq`. The events of the messages are written by `send`. */
  readonly event: <K extends EventKind>(event: NewEvent<K>) => Effect.Effect<number, Unavailable>
  /**
   * The row of `outbox` and its event. Refuses a key in the text (`no-key`), one over the limit (`message-too-long`), and
   * a kind that does not go from that role to that one (`message-route`). Its text is read with `readText`: its
   * file is written after the commit.
   */
  readonly send: (message: NewMessage) => Effect.Effect<Uuid, Refused | Unavailable>
  /**
   * One that was kept before this transaction. Only for `Stages.announce`: which text a message quotes is known when the
   * rows are written. Whoever knows it before reads it before, with the one of the store.
   */
  readonly readText: (kept: KeptText) => Effect.Effect<string, FileFailed | Unavailable>
  /** Before something that crosses to git, a record or a process. `data` is all that finishing it needs. */
  readonly intend: (intent: {
    readonly kind: IntentKind
    readonly subject: string
    readonly data: Schema.Json
    readonly id?: Uuid
  }) => Effect.Effect<Uuid, Unavailable>
  readonly settle: (intent: Uuid) => Effect.Effect<void, Unavailable>
  /**
   * What this call answers if it is repeated, in the same transaction as what it did: `Call.kept` makes the row. Fails when
   * there is one with an `output`, so that all of this transaction is undone. Takes the place of one that had none.
   */
  readonly keepCall: (call: KeptCall) => Effect.Effect<void, AlreadyKept | Unavailable>
}

/** Only the envelope is used, to recognize a post that was still on the board at upgrade. */
export type SkippedPost = Omit<OutboxRow, "kind"> & { readonly kind: string }

export interface UnknownMessages {
  readonly mailbox: "inbox" | "outbox"
  readonly address: string
  readonly kind: string
  readonly count: number
}

export interface ProjectStore extends StoreOf<ProjectTables, ProjectWrites> {
  /** Count messages a newer program left, without trying to decode their rows. */
  readonly unknownMessages: Effect.Effect<ReadonlyArray<UnknownMessages>, Unavailable>
  readonly skippedPost: (message: string) => Effect.Effect<SkippedPost | undefined, Unavailable>
  /** Before the transaction that names it. One that no row names is removed by `cleanup`. Fails inside a transaction. */
  readonly keepText: (text: string) => Effect.Effect<KeptText, FileFailed>
  /** Fails if the file is not the one that was kept, and inside a transaction. */
  readonly readText: (kept: KeptText) => Effect.Effect<string, FileFailed | Unavailable>
}

/** `.mstack/state/state.db` of the project of this call. Implemented by A2, `src/core/state`. */
export class Store extends Context.Service<Store, ProjectStore>()("mstack/Store") {}

/** The stores of other projects of this computer, for `account use --all`. Implemented by A2, `src/core/state`. */
export class Stores extends Context.Service<Stores, {
  /** Fails inside a transaction. */
  readonly open: (projectFolder: string) => Effect.Effect<ProjectStore, Unavailable, Scope.Scope>
}>()("mstack/Stores") {}

// ---------------------------------------------------------------- the store of the computer

export type MachineTables = typeof machineTables

/** `~/.mstack/machine.db`. Implemented by A2, `src/core/state`. */
export class MachineStore extends Context.Service<MachineStore, StoreOf<MachineTables, Writes<MachineTables>>>()("mstack/MachineStore") {}
