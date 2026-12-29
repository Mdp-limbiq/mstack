import { Cause, Effect, Option, Schema, Stream } from "effect"
import { exitCodeOf, exitCodes, Failure, Misused, Refused, Unavailable } from "../schema/errors.ts"
import type { ExitCode } from "../schema/errors.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import { CallLog } from "../services/call-log.ts"
import type { KeptCall } from "../services/call-log.ts"
import { isTheOwner, nameOf } from "./caller.ts"
import type { Caller } from "./caller.ts"
import { commandOf, everyProgram, outputsOf, writesWith } from "./contract.ts"
import type { AnyProgram, Call, Form, Handler } from "./contract.ts"
import { schemaOf, strict } from "./fields.ts"
import type { Field } from "./fields.ts"
import { selectedForInit } from "./find-place.ts"
import { Place } from "./place.ts"
import { keptOf } from "./trace.ts"
import type { Trace } from "./trace.ts"

// What the command line and the tools share: who may, the input against its schema, the same id twice, and the run.

export type Format = "text" | "json"

/** Where the result goes, piece by piece, so that `--follow` prints as it comes. */
export type Write<E> = (text: string) => Effect.Effect<void, E>

export interface Order {
  readonly word: string
  /** As it was given: keys of the fields, with values of the JSON kind. */
  readonly given: Readonly<Record<string, unknown>>
  readonly call: Call
  readonly format: Format
  /** Whoever calls knows the id of this call, so they can repeat it. */
  readonly repeatable: boolean
  readonly trace: Trace
  /** For what went wrong and changes nothing of how it ended. */
  readonly warn: (line: string) => Effect.Effect<void>
}

export const mayRun = (command: string, its: Form, caller: Caller): Effect.Effect<void, Refused> => {
  if (its.who.length === 1 && its.who[0] === "owner" && its.refusals.includes("not-the-owner") && !isTheOwner(caller, undefined)) {
    return Effect.fail(new Refused({ rule: "not-the-owner", says: "Only the owner does this", satisfy: "Run it in a terminal" }))
  }
  const name = nameOf(caller)
  return its.who.includes(name) ? Effect.void : Effect.fail(
    new Refused({
      rule: caller._tag === "Role" && its.refusals.includes("not-the-supervisor") ? "not-the-supervisor" : everyProgram.notYours,
      says: `\`mstack ${command}\` is not for ${name}`,
      satisfy: `It is run by: ${its.who.join(", ")}`
    })
  )
}

export const decodeInput = (
  its: Form,
  given: unknown,
  keep?: (field: Field) => boolean
): Effect.Effect<Record<string, unknown>, Misused> =>
  Schema.decodeUnknownEffect(schemaOf(its.input, keep), strict)(given).pipe(
    Effect.mapError((error) => new Misused({ says: error.message })),
    Effect.flatMap((input) => {
      const wrong = its.together?.(input)
      return wrong === undefined ? Effect.succeed(input) : Effect.fail(new Misused({ says: wrong }))
    })
  )

/** The first figure that is not 0 stays. */
const worst = (before: ExitCode, one: 0 | 1 | 4): ExitCode => (before === 0 ? one : before)

const textOf = (handler: Handler<Form>, output: unknown): string =>
  handler.print?.(output) ?? (typeof output === "string" ? output : JSON.stringify(output))

/** Each piece ends its own line, except a text that is one whole page. */
const line = (text: string): string => (text === "" || text.endsWith("\n") ? text : `${text}\n`)

const Kept = Schema.fromJsonString(Schema.Array(Schema.Unknown))

export const execute = Effect.fnUntraced(function*<E>(
  program: AnyProgram,
  { call, format, given, repeatable, trace, warn, word }: Order,
  write: Write<E>
) {
  const its = program.contract.forms[word]!
  const handler = program.handlers[word]!
  const command = commandOf(program.name, word)
  yield* mayRun(command, its, call.caller)
  const input = yield* decodeInput(its, given)

  const encode = Schema.encodeUnknownEffect(its.output)
  const decode = Schema.decodeUnknownEffect(its.output)
  const show = Effect.fnUntraced(function*(output: unknown) {
    yield* write(line(format === "json" ? JSON.stringify(yield* encode(output)) : textOf(handler, output)))
  })
  const showAll = handler.printAll !== undefined && format === "text"
    ? (outputs: ReadonlyArray<unknown>) => write(line(handler.printAll!(outputs)))
    : (outputs: ReadonlyArray<unknown>) => Effect.forEach(outputs, show, { discard: true })
  const codeOf = (outputs: ReadonlyArray<unknown>) =>
    outputs.reduce<ExitCode>((code, one) => worst(code, handler.code?.(one) ?? 0), 0)

  const writes = writesWith(its, input)
  const log = writes && repeatable ? Option.getOrUndefined(yield* Effect.serviceOption(CallLog)) : undefined
  const isInit = command === "init"
  const place = isInit && log !== undefined ? Option.getOrUndefined(yield* Effect.serviceOption(Place)) : undefined
  // A rejected selection keeps the hash of the attempted command, not that of a repeatable result.
  const selected = place !== undefined
    ? yield* Effect.provideService(selectedForInit, Place, place)
    : undefined
  trace.inputHash = sha256(canonical({ command, input: yield* Schema.encodeUnknownEffect(schemaOf(its.input))(input) }))
  /** The first call with this id gave its result, and this one gives the same. */
  const repeat = Effect.fnUntraced(function*(before: KeptCall & { readonly output: string }) {
    trace.leavesRow = false
    if (before.input_hash !== trace.inputHash) {
      return yield* new Refused({
        rule: everyProgram.sameId,
        says: `The request id ${call.requestId} was already used for \`mstack ${before.program}\` with another input`,
        satisfy: "Leave out `--request-id`, or give the same input"
      })
    }
    const read = Schema.decodeUnknownEffect(Kept)(before.output)
    const decoded = isInit ? yield* Effect.gen(function*() {
      const unreadable = new Unavailable({ needs: "the saved init result", says: "it is not one valid init answer" })
      const [only, ...more] = yield* read.pipe(Effect.mapError(() => unreadable))
      if (place === undefined || before.program !== "init" || before.exit_code !== 0 || only === undefined || more.length !== 0) return yield* unreadable
      const { initResultAt } = yield* Effect.promise(() => import("../records/new-project/where.ts"))
      const { output, same } = yield* initResultAt(selected, only, call.caller).pipe(Effect.provideService(Place, place))
      if (!same) return yield* new Refused({
        rule: everyProgram.sameId,
        says: `The request id ${call.requestId} was already used for \`mstack init\` with another project`,
        satisfy: "Leave out `--request-id`, or give the same project"
      })
      return [output]
    }) : yield* Effect.flatMap(read, (outputs) => Effect.forEach(outputs, (one) => decode(one)))
    trace.code = before.exit_code
    yield* showAll(decoded)
    return before.exit_code
  })
  const before = log === undefined ? undefined : yield* log.find(call.requestId)
  if (before !== undefined) return yield* repeat(before)

  const encodeNow = Schema.encodeUnknownSync(its.output)
  const kept = (...some: ReadonlyArray<unknown>) =>
    log === undefined ? undefined : keptOf(trace, codeOf(some), some.map((one) => encodeNow(one)))
  const outputs = outputsOf(its, handler, input, { ...call, kept })
  if (!writes && (handler.printAll === undefined || format === "json")) {
    return yield* outputs.pipe(
      Stream.runFoldEffect(
        (): ExitCode => 0,
        (code, one) => {
          const now = worst(code, handler.code?.(one) ?? 0)
          trace.code = now
          return Effect.as(show(one), now)
        }
      )
    )
  }
  const ran = yield* Stream.runCollect(outputs).pipe(
    Effect.map((all) => ({ all })),
    // Two came at once with this id, and the store undid what this one did
    Effect.catchTag("AlreadyKept", () => Effect.map(log?.find(call.requestId) ?? Effect.undefined, (first) => ({ first })))
  )
  if (!("all" in ran)) {
    if (ran.first !== undefined) return yield* repeat(ran.first)
    return yield* new Unavailable({ needs: "the store", says: "this call was already done, and its result is not there" })
  }
  const { all } = ran
  const code = codeOf(all)
  trace.code = code
  if (log !== undefined) {
    // It was done, so a row that cannot be written does not make it a failure
    yield* log.keep(keptOf(trace, code, yield* Effect.forEach(all, (one) => encode(one)))).pipe(Effect.catchTag("Unavailable", () => warn("the result was not kept. Do not repeat this call with the same id")))
  }
  yield* showAll(all)
  return code
})

interface Explained {
  readonly code: ExitCode
  readonly says: string
}

/** What is said when it did not end with 0, and with which code. The same words on standard error and in a tool. */
export const explain = (cause: Cause.Cause<unknown>): Explained => {
  try {
    return explained(cause)
  } catch {
    // What broke may be anything, and even a field of it may break when it is read
    return { code: exitCodes.unavailable, says: "a fault of mstack, and what broke cannot be read\n" }
  }
}

const explained = (cause: Cause.Cause<unknown>): Explained => {
  const error = Cause.squash(cause)
  if (Schema.is(Failure)(error)) {
    const code = exitCodeOf(error)
    switch (error._tag) {
      case "Refused":
        return { code, says: `refused: ${error.rule}\n${error.says}\n${error.satisfy}\n` }
      case "Unavailable":
        return { code, says: `could not run: ${error.message}\n` }
      default:
        return { code, says: `${error.message}\n` }
    }
  }
  // What git and the disk said, and what a program did not expect
  const { _tag, message } = (error ?? {}) as { readonly _tag?: string; readonly message?: string }
  return {
    code: exitCodes.unavailable,
    says: _tag === undefined ? `a fault of mstack: ${Cause.pretty(cause)}\n` : `could not run: ${message}\n`
  }
}
