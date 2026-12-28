import { Context } from "effect"
import type { Effect, Stream } from "effect"
import type { Caller } from "../program/caller.ts"
import type { Project } from "../program/place.ts"
import type { ExitCode, Unavailable } from "../schema/errors.ts"

/** One command that has to run where the team is. */
export interface RemoteCommand {
  /** Its `host` is not null. */
  readonly project: Project
  /** With `account`, its form is the first of `args`. */
  readonly program: string
  /** As they were given, less `--project` and `--request-id`: this service adds both. */
  readonly args: ReadonlyArray<string>
  readonly input: Uint8Array | undefined
  /** It was checked here. It travels in `MSTACK_CALLER`, because the id of a chat does not cross SSH. */
  readonly caller: Caller
  readonly requestId: string
  /** Then it is kept in `pending` when there is no connection, and it ends with 0 and "kept, not sent yet". */
  readonly writes: boolean
}

export type RemoteOutput =
  | { readonly _tag: "Out"; readonly bytes: Uint8Array }
  | { readonly _tag: "Err"; readonly bytes: Uint8Array }
  | { readonly _tag: "End"; readonly code: ExitCode }

/** Implemented by C3, `src/remote`. The frame calls it: a program does not know that it runs on another computer. */
export class Remote extends Context.Service<Remote, {
  /** What the program prints there, as it comes, and its exit code at the end. The 255 of `ssh` is `Unavailable`. */
  readonly run: (command: RemoteCommand) => Stream.Stream<RemoteOutput, Unavailable>
  /** The version that is installed there. Another major or minor is `Unavailable`, and says which side to update. */
  readonly version: (host: string) => Effect.Effect<string, Unavailable>
  /** Sends the rows of `pending` in their order. Gives the ones that the server refused. For the notifier. */
  readonly sendPending: (project: Project) => Effect.Effect<
    ReadonlyArray<{ readonly requestId: string; readonly program: string; readonly says: string }>,
    Unavailable
  >
}>()("mstack/Remote") {}
