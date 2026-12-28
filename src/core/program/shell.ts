import * as NodeRuntime from "@effect/platform-node/NodeRuntime"
import { Cause, Data, Deferred, Effect, Exit, Fiber, Layer, Logger, Stream } from "effect"
import { randomUUID } from "node:crypto"
import type { EventEmitter } from "node:events"
import { Misused, Refused, Unavailable } from "../schema/errors.ts"
import type { ExitCode } from "../schema/errors.ts"
import { Uuid } from "../schema/ids.ts"
import { CallLog } from "../services/call-log.ts"
import { Remote } from "../services/remote.ts"
import { parseCommand } from "./arguments.ts"
import type { Parsed } from "./arguments.ts"
import { checkBeforeItGoes } from "./before-it-goes.ts"
import { findCaller, nameOf } from "./caller.ts"
import type { Caller, Found } from "./caller.ts"
import { commandOf, endsWhenStoppedWith, everyProgram, toolNameOf, writesWith } from "./contract.ts"
import type { AnyProgram, Contract, Form } from "./contract.ts"
import { execute, explain, mayRun } from "./execute.ts"
import { now } from "./fields.ts"
import { findPlace, selectedForInit } from "./find-place.ts"
import { helpOf } from "./help.ts"
import { inputKindOf, needsInput, readFields } from "./input.ts"
import { Place } from "./place.ts"
import { leaveRow, notKept, traceOf } from "./trace.ts"
import type { Trace } from "./trace.ts"
import { versionLine } from "./version.ts"
import { isIts, notIts, refuseTaken } from "./whose.ts"

// A program as a command. The only file of the frame that knows of a process: its arguments, its streams and its end.

/** `| head` closed the other end. It is not an error. */
class ReaderGone extends Data.TaggedError("ReaderGone")<{}> {}

/** Waits until the bytes are out, so that ending the process cuts nothing. */
const writeTo = (stream: NodeJS.WriteStream) => (text: string | Uint8Array): Effect.Effect<void, ReaderGone | Unavailable> =>
  Effect.callback((resume) => {
    stream.write(text, (error) => {
      if (error === null || error === undefined) return resume(Effect.void)
      const code = (error as NodeJS.ErrnoException).code
      resume(Effect.fail(
        code === "EPIPE" || code === "ERR_STREAM_DESTROYED"
          ? new ReaderGone()
          : new Unavailable({ needs: "standard output", says: error.message })
      ))
    })
  })

const readAll = Effect.tryPromise({
  try: async () => {
    const parts: Array<Uint8Array> = []
    for await (const part of process.stdin) parts.push(typeof part === "string" ? Buffer.from(part) : part)
    return Buffer.concat(parts)
  },
  catch: (error) => new Unavailable({ needs: "standard input", says: String(error) })
})

/** A role has a tool with the same name, and its shell cannot open the store: the sandbox does not let it write there. */
const refuseInSession = (its: Contract, word: string, found: Extract<Found, { _tag: "InsideSession" }>) =>
  new Refused({
    rule: everyProgram.useTheTool,
    says: `This shell is of the session of ${found.mark?.address ?? "a role"}, and a role does not run mstack from it`,
    satisfy: `Call the tool \`${toolNameOf(its.name, word)}\` of your session. If you do not have it, it is not for your role`
  })

export interface RunOptions {
  readonly args: ReadonlyArray<string>
  /** The way to a server, when this build has it. */
  readonly remote?: (() => Promise<Layer.Layer<Remote, Unavailable, Place>>) | undefined
  /** Where the calls are kept, when this build has it. */
  readonly calls?: (() => Promise<Layer.Layer<CallLog, Unavailable, Place>>) | undefined
  /** For a test of a program that only a role runs. A shell cannot give it. */
  readonly caller?: Caller
}

const toServer = Effect.fnUntraced(function*(
  its: Contract,
  parsed: Extract<Parsed, { _tag: "Run" }>,
  { args, remote }: RunOptions,
  rest: { readonly caller: Caller; readonly requestId: Uuid; readonly input: Uint8Array | undefined }
) {
  const project = yield* (yield* Place).project
  if (remote === undefined) {
    return yield* new Unavailable({
      needs: project.host ?? "the server",
      says: `${project.name} runs on a server, and this build of mstack cannot reach one`
    })
  }
  const out = writeTo(process.stdout)
  const err = writeTo(process.stderr)
  const layer = yield* Effect.promise(remote)
  const [name, ...form] = its.name.split(" ")
  return yield* Effect.gen(function*() {
    const there = yield* Remote
    return yield* there.run({
      project,
      program: name!,
      args: [...form, ...withoutOurs(args)],
      input: rest.input,
      caller: rest.caller,
      requestId: rest.requestId,
      writes: writesWith(its.forms[parsed.word]!, parsed.given)
    }).pipe(
      Stream.runFoldEffect((): ExitCode => 3, (code, one) =>
        one._tag === "End"
          ? Effect.succeed(one.code)
          : Effect.as((one._tag === "Out" ? out : err)(one.bytes), code))
    )
  }).pipe(Effect.provide(layer))
})

/** The project and the id are given again on the other side, each in its own way. */
const withoutOurs = (args: ReadonlyArray<string>): ReadonlyArray<string> =>
  args.filter((one, index) =>
    !/^--(project|request-id)(=|$)/.test(one) && !["--project", "--request-id"].includes(args[index - 1] ?? "")
  )

const isUuid = (text: string) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(text)

const warn = (line: string) => writeTo(process.stderr)(`mstack: ${line}\n`).pipe(Effect.ignore)

const runParsed = Effect.fnUntraced(function*(
  program: AnyProgram,
  parsed: Extract<Parsed, { _tag: "Run" }>,
  options: RunOptions,
  trace: Trace
) {
  const its = program.contract
  const { common, word } = parsed
  const form = its.forms[word]!
  const caller = options.caller ?? (yield* whoCalls(its, parsed, trace))
  yield* mayRun(commandOf(its.name, word), form, caller)
  if (common.requestId !== undefined && !isUuid(common.requestId)) {
    return yield* new Misused({ says: "--request-id is not a UUID" })
  }
  const call = { caller, requestId: trace.requestId }

  const reads = inputKindOf(form) !== "none" && form.readsInput?.(parsed.given) !== false && (needsInput(form) || !process.stdin.isTTY)
  const bytes = reads ? yield* readAll : undefined

  const elsewhere = its.name === "init"
    ? Effect.map(selectedForInit, (project) => project !== undefined && project.host !== null)
    : isElsewhere
  if (its.runsOn === "project" && form.startsHere?.(parsed.given) !== true && (yield* elsewhere)) {
    yield* checkBeforeItGoes(form, parsed.given, bytes, caller)
    // The server leaves the row of what it ran. The one from here is of a call that did not get there
    return yield* toServer(its, parsed, options, { ...call, input: bytes }).pipe(
      Effect.tap(() => Effect.sync(() => void (trace.leavesRow = false)))
    )
  }
  const fields = bytes === undefined ? {} : yield* readFields(form, bytes)
  return yield* execute(
    program,
    {
      word,
      given: { ...parsed.given, ...fields },
      call,
      format: common.json ? "json" : "text",
      repeatable: common.requestId !== undefined,
      trace,
      warn
    },
    writeTo(process.stdout)
  ).pipe(Effect.provide(program.layer))
})

/** The project of this call is on a server. With no project there is nothing to go to, and the program says so if it needs one. */
const isElsewhere = Effect.gen(function*() {
  const place = yield* Place
  return yield* place.project.pipe(
    Effect.map((project) => project.host !== null),
    Effect.catchTag("Misused", () => Effect.succeed(false))
  )
})

const whoCalls = Effect.fnUntraced(function*(its: Contract, { given, word }: Extract<Parsed, { _tag: "Run" }>, trace: Trace) {
  const look = (registered: Parameters<typeof findCaller>[0]["registered"]) =>
    findCaller({
      env: process.env,
      inputIsTerminal: process.stdin.isTTY === true,
      anyTerminal: [process.stdin, process.stdout, process.stderr].some((one) => one.isTTY === true),
      registered
    })
  const first = look(undefined)
  if (first._tag === "InsideSession") {
    // The sandbox of a role does not let its shell write in a store
    trace.leavesRow = false
    return yield* refuseInSession(its, word, first)
  }
  if (first._tag !== "Chat") return first
  const registered = yield* (yield* Place).controller
  const found = look(registered?.chat)
  if (found._tag === "InsideSession") return first
  if (its.runsOn !== "project") return found
  // It is registered for the projects of its folder. With `--project` it is one more chat for any other, and the server
  // cannot see it
  const project = yield* (yield* Place).project.pipe(Effect.catchTag("Misused", () => Effect.undefined))
  if (project === undefined) return found
  const isRegistered = found._tag === "Controller" && registered !== undefined
  if (isRegistered && isIts(registered, project)) return found
  const form = its.forms[word]!
  if (!form.who.includes("chat")) return isRegistered ? yield* notIts(project) : found
  // Another chat may read there, and not write. It would be kept, when the server does not answer
  if (!writesWith(form, given)) return first
  if (form.refusals.includes("not-registered")) return isRegistered ? yield* notIts(project) : found
  yield* refuseTaken(project, first)
  return first
})

/** Until the end of the call, only this one hears of what broke where nobody waits for it: `main.ts` ends the process at once. */
const hear = (broke: (error: unknown) => void) => {
  const its: EventEmitter = process
  return Effect.forEach(["uncaughtException", "unhandledRejection"], (event) =>
    Effect.acquireRelease(
      Effect.sync(() => {
        const others = its.rawListeners(event) as ReadonlyArray<(...args: Array<unknown>) => void>
        its.removeAllListeners(event).on(event, broke)
        return others
      }),
      (others) => Effect.sync(() => {
        its.off(event, broke)
        for (const one of others) its.on(event, one)
      })
    ), { discard: true })
}

/**
 * The work, that also ends when something breaks in a timer, a listener or a promise. Then it is told to stop and nobody waits
 * for it: it can be in a part that cannot be interrupted, waiting for the very thing that broke. A signal does wait.
 * `late`: what broke once the work had ended.
 */
const untilItBreaks = Effect.fnUntraced(function*<A, E, R>(work: Effect.Effect<A, E, R>) {
  const end = yield* Deferred.make<A, E>()
  let first: Cause.Cause<never> | undefined
  let late: Cause.Cause<never> | undefined
  yield* hear((error) => {
    // What broke in a timer that repeats breaks again
    if (first !== undefined) return
    first = Cause.die(error)
    if (!Deferred.doneUnsafe(end, Effect.failCause(first))) late = first
  })
  const running = yield* Effect.forkDetach(Effect.onExit(work, (exit) => Deferred.done(end, exit)))
  const stop = Effect.sync(() => running.interruptUnsafe())
  return {
    run: Effect.interruptible(Deferred.await(end)).pipe(
      Effect.onInterrupt(() => Effect.andThen(stop, Deferred.await(end))),
      Effect.onError(() => stop)
    ),
    late: () => late
  }
})

const codeWhenStopped = (program: AnyProgram, parsed: Parsed): 0 | 3 =>
  parsed._tag === "Run" && endsWhenStoppedWith(program.contract.forms[parsed.word]!, parsed.given) ? 0 : 3

type Ended = Parameters<typeof leaveRow>[1]

/**
 * What broke may have left a transaction of this process open, and its store would never answer. Apart from the call, so that
 * the limit can cut it and a signal cannot.
 */
const leaveRowSoon = (trace: Trace, end: Ended) =>
  leaveRow(trace, end, warn).pipe(
    Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => warn(notKept) }),
    Effect.forkDetach,
    Effect.flatMap(Fiber.await)
  )

/** `mstack <program>`, from its words to its exit code. */
export const command = (program: AnyProgram, options: RunOptions): Effect.Effect<ExitCode> => {
  const its = program.contract
  const parsed = parseCommand(its, options.args)
  if (parsed._tag === "Help") return printed(helpOf(its, parsed.word))
  if (parsed._tag === "Version") return printed(`${versionLine}\n`)

  const common = parsed._tag === "Run" ? parsed.common : undefined
  const id = common?.requestId ?? ""
  const trace = traceOf({
    requestId: Uuid.make(isUuid(id) ? id.toLowerCase() : randomUUID()),
    program: commandOf(its.name, parsed.word ?? "only"),
    // The zero of `performance` is the start of the process
    startedAt: 0
  }, options.args)

  const work = (parsed._tag === "Wrong"
    ? Effect.fail(new Misused({ says: parsed.says }))
    : runParsed(program, parsed, options, trace)) as Effect.Effect<ExitCode, unknown, Place>

  const broke = (cause: Cause.Cause<unknown>): Effect.Effect<Ended> => {
    const { code, says } = explain(cause)
    const more = code === 2 ? `\`mstack ${its.name}${wordOf(parsed)} --help\` says how it is used.\n` : ""
    return writeTo(process.stderr)(`mstack ${its.name}: ${says}${more}`).pipe(Effect.ignore, Effect.as({ code, cause }))
  }

  // A signal interrupts the work, and not what is left to say and to write after it
  const whole = Effect.uninterruptible(Effect.scoped(Effect.gen(function*() {
    const { late, run } = yield* untilItBreaks(work)
    const end = yield* run.pipe(
      Effect.map((code): Ended => ({ code, cause: undefined })),
      Effect.catchCause((cause): Effect.Effect<Ended> => {
        if (Cause.hasInterruptsOnly(cause)) {
          // Nothing broke, so there is no failure to count
          const ended: Ended = { code: codeWhenStopped(program, parsed), cause: undefined }
          return ended.code === 0
            ? Effect.succeed(ended)
            : writeTo(process.stderr)(`mstack ${its.name}: could not finish: it was asked to stop\n`).pipe(Effect.ignore, Effect.as(ended))
        }
        if (Cause.squash(cause) instanceof ReaderGone) return Effect.succeed({ code: trace.code ?? 0, cause: undefined })
        return broke(cause)
      })
    )
    yield* leaveRowSoon(trace, end)
    const after = late()
    if (after === undefined) return end.code
    const last = yield* broke(after)
    // In place of the first one
    yield* leaveRowSoon(trace, last)
    return last.code
  })))
  return withCalls(whole, its.keepsCalls === false ? { ...options, calls: undefined } : options).pipe(
    Effect.provideServiceEffect(Place, findPlace({
      folder: process.cwd(), project: common?.project, env: process.env, forInit: parsed._tag === "Run" && its.name === "init"
    })),
    Effect.provideService(Logger.LogToStderr, true)
  )
}

/** Runs no program, and leaves no row. */
const printed = (text: string): Effect.Effect<ExitCode> => writeTo(process.stdout)(text).pipe(Effect.ignore, Effect.as(0))

/** When there is nowhere to keep the calls, a program runs all the same, unless it has to look for a call before it. */
const withCalls = <A>(work: Effect.Effect<A, never, Place>, { calls }: RunOptions): Effect.Effect<A, never, Place> =>
  calls === undefined ? work : Effect.scoped(Effect.gen(function*() {
    const built = yield* Effect.exit(Effect.flatMap(Effect.promise(calls), (layer) => Layer.build(layer)))
    if (Exit.isSuccess(built)) return yield* Effect.provideContext(work, built.value)
    const failed = Effect.failCause(built.cause)
    return yield* Effect.provideService(work, CallLog, { find: () => failed, keep: () => failed, end: () => failed })
  }))

const wordOf = (parsed: Parsed): string =>
  parsed._tag === "Version" || parsed.word === undefined || parsed.word === "only" ? "" : ` ${parsed.word}`

/** Runs it as this process, and ends it. */
export const runAsProcess = (program: AnyProgram, options: RunOptions): void => {
  // Without a listener Node ends with a stack trace when `head` closes the pipe. `writeTo` already knows of it
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => {})
  NodeRuntime.runMain(command(program, options), {
    disableErrorReporting: true,
    teardown: (exit, end) =>
      end(Exit.isSuccess(exit) ? exit.value as ExitCode : codeWhenStopped(program, parseCommand(program.contract, options.args)))
  })
}
