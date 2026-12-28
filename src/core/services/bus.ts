import { Context, Schema } from "effect"
import type { Effect, Stream } from "effect"
import type { BoardPost } from "../schema/board.ts"
import type { Unavailable } from "../schema/errors.ts"
import type { ChangeName, Uuid } from "../schema/ids.ts"
import type { Stage } from "../schema/stages.ts"

/** That id is on the board with another text. It is a fault of mstack, and trying again does not repair it. */
export class OtherText extends Schema.TaggedError<OtherText>()("OtherText", { id: Schema.String }) {
  override get message() {
    return `the bus has another text for the message ${this.id}`
  }
}

export interface BusEvent {
  /** Only for giving it back in `read`. */
  readonly position: number
  /** Undefined for what is not a message of mstack: it moves the position and nothing else. */
  readonly post: BoardPost | undefined
}

export interface ChangeTask {
  readonly change: ChangeName
  readonly title: string
  readonly stage: Stage
  /** The address of who owes the next step, or null. */
  readonly owes: string | null
}

/**
 * The board of the project, by HTTP on this computer. Implemented by A4, `src/bus`. Only the plugin of the supervisor has
 * it: a program writes in `outbox`, with `send` of the store.
 *
 * `deliver` and `receive` are what the two fibers of the supervisor call. The others are for its recovery and its health.
 * `Unavailable`: it does not answer, so the messages wait in `outbox` and the work goes on.
 */
export class Bus extends Context.Service<Bus, {
  /** How to start the server, on the port that is kept in `service`. The supervisor owns the process. */
  readonly server: (port: number) => {
    readonly program: string
    readonly args: ReadonlyArray<string>
    readonly env: Readonly<Record<string, string>>
  }
  /** The same id twice is one message. Gives the id of the board. */
  readonly post: (post: BoardPost) => Effect.Effect<string, Unavailable | OtherText>
  readonly find: (id: Uuid) => Effect.Effect<BoardPost | undefined, Unavailable>
  /** What came after a position, and then what comes. It ends only with an error. */
  readonly read: (after: number) => Stream.Stream<BusEvent, Unavailable>
  /** Posts each row of `outbox` with no `bus_id`, in their order, and writes it. Gives how many. */
  readonly deliver: Effect.Effect<number, Unavailable | OtherText>
  /** Writes what arrives in `inbox`, with the cursor, in one transaction. What is not in `outbox` is a flag. It does not end. */
  readonly receive: Effect.Effect<never, Unavailable>
  /** At each start: the generation, and what was posted in the last ten minutes. */
  readonly recover: Effect.Effect<void, Unavailable | OtherText>
  /** Reads real messages: a damaged server still accepts posts. */
  readonly health: Effect.Effect<void, Unavailable>
  /** Moves the log aside, so that the next start makes another one. The server has to be stopped. */
  readonly newLog: Effect.Effect<void, Unavailable>
  /** The tasks that a person sees on the board. It writes only what differs. */
  readonly showTasks: (tasks: ReadonlyArray<ChangeTask>) => Effect.Effect<void, Unavailable>
}>()("mstack/Bus") {}
