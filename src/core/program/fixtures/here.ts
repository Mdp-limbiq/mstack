import { Effect } from "effect"
import type { Layer } from "effect"
import { randomUUID } from "node:crypto"
import type { Misused, Unavailable } from "../../schema/errors.ts"
import { Uuid } from "../../schema/ids.ts"
import type { CallLog } from "../../services/call-log.ts"
import { parseCommand } from "../arguments.ts"
import { findCaller } from "../caller.ts"
import type { Caller } from "../caller.ts"
import { commandOf } from "../contract.ts"
import type { AnyProgram } from "../contract.ts"
import { execute, explain } from "../execute.ts"
import { findPlace } from "../find-place.ts"
import { Place } from "../place.ts"
import { leaveRow, traceOf } from "../trace.ts"

export interface HereOptions {
  readonly args: ReadonlyArray<string>
  readonly cwd: string
  readonly env: Readonly<Record<string, string>>
  /** The keys that standard input would give. */
  readonly input: Readonly<Record<string, unknown>>
  readonly calls?: Layer.Layer<CallLog, Misused | Unavailable, Place>
}

/**
 * A command in this process, and not in one of its own: the same words, place, caller, input, run and answer. Starting
 * Node for each one takes most of the time of a test. What only a process has (its standard input, a signal, its death)
 * needs `Processes`.
 */
export const runHere = Effect.fnUntraced(function*(program: AnyProgram, { args, cwd, env, input, calls }: HereOptions) {
  const parsed = parseCommand(program.contract, args)
  if (parsed._tag !== "Run") return yield* Effect.die(new Error(`these words run nothing: ${args.join(" ")}`))
  const { common, given, word } = parsed
  const caller = findCaller({ env, inputIsTerminal: false, anyTerminal: false, registered: undefined }) as Caller
  const requestId = Uuid.make(calls === undefined ? randomUUID() : common.requestId ?? randomUUID())
  const out: Array<string> = []
  const warnings: Array<string> = []
  const warn = (text: string) => Effect.sync(() => void warnings.push(`${text}\n`))
  const trace = traceOf({ requestId, program: commandOf(program.name, word), startedAt: performance.now() }, args)
  const run = execute(program, {
    word,
    given: { ...given, ...input },
    call: { caller, requestId },
    format: common.json ? "json" : "text",
    repeatable: calls !== undefined && common.requestId !== undefined,
    trace,
    warn
  }, (text) => Effect.sync(() => void out.push(text))).pipe(
    Effect.matchCauseEffect({
      onSuccess: (code) => Effect.as(leaveRow(trace, { code, cause: undefined }, warn), { code, says: "" }),
      onFailure: (cause) => {
        const end = explain(cause)
        return Effect.as(leaveRow(trace, { code: end.code, cause }, warn), end)
      }
    })
  )
  const { code, says } = yield* (calls === undefined ? run : Effect.provide(run, calls)).pipe(
    Effect.provideServiceEffect(Place, findPlace({ folder: cwd, project: common.project, env, forInit: program.name === "init" })),
    Effect.scoped
  )
  return { exitCode: code as number, stdout: out.join(""), stderr: (says === "" ? "" : `mstack ${program.name}: ${says}`) + warnings.join("") }
})
