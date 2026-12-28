import { Context, Schema } from "effect"
import type { Effect, Stream } from "effect"
import type { Address } from "../schema/address.ts"
import type { Unavailable } from "../schema/errors.ts"
import type { AccountId, ChangeName, Day, Effort, Slug, TeamRole, Time, Uuid } from "../schema/ids.ts"
import type { Need } from "./capabilities.ts"
import type { UsePurpose } from "../schema/tables/usage.ts"
import type { KeptText } from "./store.ts"

// The few services of dsh that mstack calls. Only src/dsh knows what is behind them, and `Unavailable` is that dsh could
// not do it. The one of the sandbox is in tree.ts, with who uses it.

/** The session is in a turn, or compacting. It can be tried after the next turn. */
export class HostBusy extends Schema.TaggedError<HostBusy>()("HostBusy", { session: Schema.String }) {
  override get message(): string {
    return `the session ${this.session} is in a turn`
  }
}

/** dsh has no open session with that id. */
export class NotOpen extends Schema.TaggedError<NotOpen>()("NotOpen", { session: Schema.String }) {
  override get message(): string {
    return `dsh has no open session ${this.session}`
  }
}

/** Who works, with what and where. */
export interface SessionPlan {
  /** The one of the table `session`. */
  readonly session: Uuid
  readonly address: Address
  readonly role: TeamRole
  /** The one that it writes or reads, also when a CTO writes it itself. */
  readonly change: ChangeName | null
  readonly model: string
  readonly effort: Effort
  readonly account: AccountId
  readonly folder: string
  /** Other folders where it may write. dsh forgets them, so they are given each time that it is resumed. */
  readonly also_writes: ReadonlyArray<string>
  /** Its prompt, byte by byte. The same file each time that it is resumed. */
  readonly brief: KeptText
}

export interface OpenedSession {
  /** The id that dsh gave it, for `dsh_session`. */
  readonly dsh_session: string
  /** What was read back, and not what was asked for. */
  readonly model: string
  readonly effort: Effort
  readonly has: ReadonlySet<Need>
}

export type EndOfTurn =
  | { readonly _tag: "Ended" }
  | { readonly _tag: "Cancelled" }
  /** The account is spent, by one of the codes of its provider. */
  | { readonly _tag: "Quota"; readonly code: string | null; readonly resets_at: Time | null }
  | { readonly _tag: "Failed"; readonly why: string }

/** Of all the session until now, as dsh measures them, in milliseconds. */
export interface SessionTimes {
  /** From the start of each request until its answer was whole, with the waits of its retries. */
  readonly llm_ms: number
  readonly tool_ms: number
  /** Until the first token of each answer. */
  readonly ttft_ms: number
  /** How many answers `ttft_ms` is of. */
  readonly ttft_steps: number
}

/** `in` is what was neither read from the cache nor written in it. */
export interface TokensUsed {
  readonly in: number
  readonly cached: number
  readonly written: number
  readonly out: number
}

export type SessionEvent = { readonly session: Uuid } & (
  | { readonly _tag: "TurnStarted"; readonly turn: number }
  | {
    readonly _tag: "TurnEnded"
    readonly turn: number
    readonly end: EndOfTurn
    /** Of the requests of the turn itself. */
    readonly tokens: TokensUsed
  }
  /** After each turn, and when it is closed. */
  | { readonly _tag: "Timed"; readonly times: SessionTimes }
  /** What it used besides: its scouts, a summary, a search, and a request that ended when its turn was over. */
  | { readonly _tag: "Used"; readonly purpose: UsePurpose; readonly tokens: TokensUsed; readonly searches: number }
  /** Its turn ended, and it has no job and no scout running. Only now can it be given something. */
  | { readonly _tag: "Idle" }
  /** The provider asked to go slower, and dsh tries again. */
  | { readonly _tag: "SlowDown" }
  | { readonly _tag: "Compacted" }
  | { readonly _tag: "Closed"; readonly why: string }
)

export interface SessionNow {
  readonly session: Uuid
  readonly idle: boolean
  /** Of its conversation, as dsh counts them. */
  readonly tokens: number
  readonly last_event_at: Time
  readonly tool_running: boolean
}

/** Something for a session to read. dsh keeps it in its record with this id, that is the one of the message of mstack. */
export interface ToSay {
  readonly id: Uuid
  readonly text: string
}

/** Where dsh has a message: in its own inbox, where no request had it yet, or in the conversation that the model is given now. */
export type WhereItIs = "waiting" | "heard"

/** The agents of dsh, one for each session. Implemented by A7, `src/dsh/roles`. */
export class Sessions extends Context.Service<Sessions, {
  /**
   * What a session of this plan will have, before anybody opens it: its brief says only what it can do. Fails when the account does not have that model.
   */
  readonly has: (
    plan: Pick<SessionPlan, "role" | "account" | "model" | "effort">
  ) => Effect.Effect<ReadonlySet<Need>, Unavailable>
  /** With the preset of its role. If the model or the effort is not the one that was asked for, it closes it and fails. */
  readonly open: (plan: SessionPlan) => Effect.Effect<OpenedSession, Unavailable>
  /** By its id, with its conversation. `Unavailable` when dsh no longer has it. */
  readonly resume: (plan: SessionPlan & { readonly dsh_session: string }) => Effect.Effect<OpenedSession, Unavailable>
  /**
   * Starts one turn with all of this, in its order. If it is in one, it waits for its end. What dsh has waiting goes as it
   * has it, and what mstack said before and is not among this goes away.
   */
  readonly message: (session: Uuid, said: string | ReadonlyArray<ToSay>) => Effect.Effect<void, Unavailable | NotOpen>
  /** Enters the turn that is running. */
  readonly steer: (session: Uuid, said: string | ToSay) => Effect.Effect<void, Unavailable | NotOpen>
  /** The messages of these that dsh has. One that is not here is nowhere that the model will see. */
  readonly find: (session: Uuid, messages: ReadonlyArray<Uuid>) => Effect.Effect<ReadonlyMap<Uuid, WhereItIs>, NotOpen>
  /** What mstack said and no request had yet is not owed any more. */
  readonly forget: (session: Uuid) => Effect.Effect<void, NotOpen>
  /** Cancels the turn, ends its scouts and leaves the session open. A `message` asked meanwhile waits, and its turn runs. */
  readonly stop: (session: Uuid, why: string) => Effect.Effect<void, Unavailable | NotOpen>
  /** Takes it out of memory. dsh keeps its log, and it can be resumed. */
  readonly close: (session: Uuid) => Effect.Effect<void, Unavailable>
  /** Another account from its next request on. The conversation goes on. */
  readonly useAccount: (session: Uuid, account: AccountId) => Effect.Effect<void, Unavailable | NotOpen>
  /** `nothing`: there was nothing to shorten. With a spent account it is `Unavailable`, and the conversation stays whole. */
  readonly compactNow: (session: Uuid) => Effect.Effect<"done" | "nothing", HostBusy | Unavailable | NotOpen>
  /** Undefined when it is not open. */
  readonly look: (session: Uuid) => Effect.Effect<SessionNow | undefined>
  readonly all: Effect.Effect<ReadonlyArray<SessionNow>>
  /** From when it is listened to. What came before is in the store. */
  readonly events: Stream.Stream<SessionEvent>
}>()("mstack/Sessions") {}

/** One goal for each session. Implemented by A8, `src/dsh/supervisor`. */
export class Goals extends Context.Service<Goals, {
  /** In place of the one that it has. dsh starts the next round alone, `rounds` of them at most. Only when it is idle. */
  readonly create: (
    session: Uuid,
    goal: { readonly text: string; readonly rounds: number }
  ) => Effect.Effect<void, HostBusy | Unavailable | NotOpen>
  /** Does nothing when there is none. */
  readonly clear: (session: Uuid) => Effect.Effect<void, Unavailable | NotOpen>
  /** The sessions whose rounds ended with the goal still there. */
  readonly spent: Stream.Stream<Uuid>
}>()("mstack/Goals") {}

export interface JobNow {
  readonly id: string
  readonly name: string
  readonly started_at: Time
}

/** Work in the background with no session that owns it, and that no role sees. Implemented by A8, `src/dsh/supervisor`. */
export class Jobs extends Context.Service<Jobs, {
  /** If one with the same name is running, gives that one and starts nothing. */
  readonly start: <E>(name: string, work: Effect.Effect<void, E>) => Effect.Effect<JobNow, Unavailable>
  readonly stop: (id: string) => Effect.Effect<void, Unavailable>
  /** Ends when it does, however it does. */
  readonly wait: (id: string) => Effect.Effect<void, Unavailable>
  readonly running: Effect.Effect<ReadonlyArray<JobNow>>
}>()("mstack/Jobs") {}

export interface ScheduledTask {
  readonly runbook: Slug
  readonly address: Address
  readonly cron: string
  readonly time_zone: string
}

/** The runbooks that have an hour, and the days of the infrastructure. Implemented by A8, `src/dsh/supervisor`. */
export class Schedules extends Context.Service<Schedules, {
  /** Leaves these and no other one. */
  readonly set: (tasks: ReadonlyArray<ScheduledTask>) => Effect.Effect<void, Unavailable>
  readonly due: Stream.Stream<{ readonly runbook: Slug; readonly due_at: Time }>
  /**
   * The days to come when a credential or the drill of a restore is due. Leaves these and no other one, and the hours of the
   * runbooks as they are. When one comes its events are written, and they are what gives a session: `session` is only the one
   * that dsh asks a task to be for, any that it knows.
   */
  readonly setDays: (days: ReadonlyArray<Day>, session: Uuid) => Effect.Effect<void, Unavailable>
}>()("mstack/Schedules") {}
