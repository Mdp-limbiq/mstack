import { Effect, Option } from "effect"
import type { Cause } from "effect"
import type { ExitCode } from "../schema/errors.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import type { Sha256, Uuid } from "../schema/ids.ts"
import { CallLog } from "../services/call-log.ts"
import type { KeptCall } from "../services/call-log.ts"
import { version } from "./version.ts"

/** What is known of a call while it runs, for the row that it leaves when it ends. */
export interface Trace {
  readonly requestId: Uuid
  /** With its word: `record put`. */
  readonly program: string
  /** Of `performance.now()`. */
  readonly startedAt: number
  /** Until its input was read, the one of what was given. */
  inputHash: Sha256
  /** False when the row is of another call with the same id, or when it cannot be written from here. */
  leavesRow: boolean
  /** How it ends with what it has answered until now. Undefined until the program answers. */
  code: ExitCode | undefined
}

export const traceOf = (one: Pick<Trace, "requestId" | "program" | "startedAt">, given: unknown): Trace => ({
  ...one,
  inputHash: sha256(canonical({ command: one.program, input: given })),
  leavesRow: true,
  code: undefined
})

const secondsOf = (trace: Trace): number => Math.round(performance.now() - trace.startedAt) / 1000

/** The row of what was done and somebody may ask again. `outputs`: as JSON. */
export const keptOf = (trace: Trace, code: ExitCode, outputs: ReadonlyArray<unknown>): KeptCall => ({
  request_id: trace.requestId,
  program: trace.program,
  version,
  input_hash: trace.inputHash,
  exit_code: code,
  seconds: secondsOf(trace),
  failure: null,
  output: JSON.stringify(outputs)
})

export const notKept = "the time of this call was not kept"

/** Writes the row of a call. It never fails: `warn` gets one line, and the call ends as it did. */
export const leaveRow = Effect.fnUntraced(function*(
  trace: Trace,
  end: { readonly code: ExitCode; readonly cause: Cause.Cause<unknown> | undefined },
  warn: (line: string) => Effect.Effect<void>
) {
  const log = Option.getOrUndefined(yield* Effect.serviceOption(CallLog))
  if (log === undefined || !trace.leavesRow) return
  yield* Effect.gen(function*() {
    // Loaded only when something broke
    const { failureOf } = end.code === 3 ? yield* Effect.promise(() => import("./failure.ts")) : { failureOf: undefined }
    yield* log.end({
      request_id: trace.requestId,
      program: trace.program,
      version,
      input_hash: trace.inputHash,
      exit_code: end.code,
      seconds: secondsOf(trace),
      failure: end.cause === undefined ? null : failureOf?.(trace.program, end.cause) ?? null
    })
  }).pipe(Effect.catchCause(() => warn(notKept)))
})
