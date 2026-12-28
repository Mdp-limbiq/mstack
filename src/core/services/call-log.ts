import { Context, Schema } from "effect"
import type { Effect } from "effect"
import type { ExitCode, Unavailable } from "../schema/errors.ts"
import { Uuid } from "../schema/ids.ts"
import type { Sha256 } from "../schema/ids.ts"
import type { FailureParts, Fingerprint, Version } from "../schema/telemetry.ts"

/** The row of `call`, less its hour. */
export interface KeptCall {
  readonly request_id: Uuid
  readonly program: string
  readonly version: Version
  readonly input_hash: Sha256
  readonly exit_code: ExitCode
  /** Until now. `end` writes the ones of the whole call. */
  readonly seconds: number
  readonly failure: Fingerprint | null
  /** JSON: the list of what was given. Null when nobody can repeat it. */
  readonly output: string | null
}

/** Another call with the same id was kept while this one worked. Its transaction is undone, and the frame gives that result. */
export class AlreadyKept extends Schema.TaggedError<AlreadyKept>()("AlreadyKept", { request_id: Uuid }) {
  override get message() {
    return `the call ${this.request_id} was already done`
  }
}

/** The row of `failure`, less its hours and its count. Made by `src/core/program/failure.ts`. */
export interface KeptFailure extends FailureParts {
  readonly fingerprint: Fingerprint
}

export interface EndedCall extends Omit<KeptCall, "failure" | "output"> {
  /** When it ended with code 3, that is also the one of what nobody foresaw. Null when it was asked to stop. */
  readonly failure: KeptFailure | null
}

/**
 * The tables `call` and `failure`. Implemented by A12: `src/core/state/call-log.ts`, that ends with
 * `export default` a layer that needs only `Place`. It uses the project's store, and `~/.mstack/machine.db` when there is
 * no project on this computer or its store does not open. `find` also looks in
 * `machine.db`, if it exists, where `init` left its result when there was no project yet; if it cannot be read, the project's
 * own store decides. It fails only when the store that may have the call is there and does not open, or when which project it
 * is cannot be read. The frame calls it, and no program does.
 */
export class CallLog extends Context.Service<CallLog, {
  /** The first result of that id. A row that ended with no result to repeat is not one. */
  readonly find: (requestId: Uuid) => Effect.Effect<(KeptCall & { readonly output: string }) | undefined, Unavailable>
  /**
   * Before it is printed: whoever asks again because the answer was lost has to find it. Does nothing if there is one,
   * as after a program that wrote it with `keepCall`, in its own transaction.
   */
  readonly keep: (call: KeptCall) => Effect.Effect<void, Unavailable>
  /**
   * Each call, when it ends. It completes the row of `keep`, whose code and result stay, or takes the place of one that
   * had no result. With a `failure`, adds one to its row, or makes it.
   */
  readonly end: (call: EndedCall) => Effect.Effect<void, Unavailable>
}>()("mstack/CallLog") {}
