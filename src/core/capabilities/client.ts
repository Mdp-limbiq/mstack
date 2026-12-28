import { Deferred, Effect, Exit, Schema, Stream } from "effect"
import { Unavailable } from "../schema/errors.ts"
import { Processes } from "../services/platform.ts"
import type { StartOptions } from "../services/platform.ts"

// Enough of MCP to ask a server whether it works: what it is, the tools that it has, and one call. A session does not use
// it: dsh has its own client.

const version = "2025-06-18"

const Answer = Schema.fromJsonString(Schema.Struct({
  id: Schema.optionalKey(Schema.Union([Schema.Number, Schema.String])),
  method: Schema.optionalKey(Schema.String),
  result: Schema.optionalKey(Schema.Unknown),
  error: Schema.optionalKey(Schema.Struct({ message: Schema.String }))
}))
const readAnswer = Schema.decodeUnknownExit(Answer)

const Hello = Schema.Struct({
  serverInfo: Schema.Struct({ name: Schema.String, version: Schema.String }),
  _meta: Schema.optionalKey(Schema.Struct({ "mstack/program": Schema.optionalKey(Schema.String) }))
})
const Tools = Schema.Struct({
  tools: Schema.Array(Schema.Struct({ name: Schema.String })),
  nextCursor: Schema.optionalKey(Schema.String)
})
const Result = Schema.Struct({
  content: Schema.Array(Schema.Struct({ type: Schema.String, text: Schema.optionalKey(Schema.String), data: Schema.optionalKey(Schema.String) })),
  isError: Schema.optionalKey(Schema.Boolean)
})

export interface Command {
  readonly program: string
  readonly args: ReadonlyArray<string>
}

/** The end of what it printed: its first lines are of npm. */
const lastOf = (text: string) => text.trim().slice(-600)

/** Starts it, and it ends with the scope. */
export const connect = Effect.fnUntraced(function*(name: string, { args, program }: Command, options: Pick<StartOptions, "cwd" | "env">) {
  const processes = yield* Processes
  const failed = (says: string) => new Unavailable({ needs: `the MCP server \`${name}\``, says })
  const server = yield* processes.start(program, args, options)
  const waiting = new Map<number, Deferred.Deferred<unknown, Unavailable>>()
  let printed = ""
  let over: Unavailable | undefined
  let count = 0

  yield* Effect.forkScoped(server.stderr.pipe(
    Stream.decodeText(),
    Stream.runForEach((text) => Effect.sync(() => {
      printed = (printed + text).slice(-4000)
    })),
    Effect.ignore
  ))
  const take = (line: string) => {
    const answer = readAnswer(line)
    // A server that prints something else in its output is not read by dsh either
    if (Exit.isFailure(answer)) return Effect.void
    const { error, id, method, result } = answer.value
    const its = method === undefined && typeof id === "number" ? waiting.get(id) : undefined
    if (its === undefined) return Effect.void
    waiting.delete(id as number)
    return error === undefined ? Deferred.succeed(its, result) : Deferred.fail(its, failed(error.message))
  }
  yield* Effect.forkScoped(server.stdout.pipe(
    Stream.decodeText(),
    Stream.splitLines,
    Stream.runForEach(take),
    Effect.ignore,
    Effect.andThen(Effect.exit(server.exitCode)),
    Effect.flatMap((exit) => {
      over = failed(`it ended${Exit.isSuccess(exit) ? ` with ${exit.value}` : ""}: ${lastOf(printed) || "it printed nothing"}`)
      return Effect.forEach([...waiting.values()], (one) => Deferred.fail(one, over!), { discard: true })
    })
  ))

  const say = (message: object) => server.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`)
  const ask = Effect.fnUntraced(function*<S extends Schema.Codec<unknown, unknown>>(schema: S, method: string, params: object) {
    if (over !== undefined) return yield* over
    const id = ++count
    const answer = yield* Deferred.make<unknown, Unavailable>()
    waiting.set(id, answer)
    // One that has just ended does not take it, and its end says why
    yield* say({ id, method, params }).pipe(Effect.ignore)
    return (yield* Schema.decodeUnknownEffect(schema)(yield* Deferred.await(answer)).pipe(
      Effect.mapError((error) => failed(`it answered \`${method}\` with something else: ${error.message}`))
    )) as S["Type"]
  })

  const { _meta, serverInfo } = yield* ask(Hello, "initialize", {
    protocolVersion: version,
    capabilities: {},
    clientInfo: { name: "mstack", version: "2" }
  })
  yield* say({ method: "notifications/initialized" })
  return {
    version: serverInfo.version,
    /** The file of what it drives, when it says it. */
    drives: _meta?.["mstack/program"],
    tools: Effect.gen(function*() {
      const all: Array<string> = []
      let cursor: string | undefined
      do {
        const { nextCursor, tools } = yield* ask(Tools, "tools/list", cursor === undefined ? {} : { cursor })
        all.push(...tools.map((one) => one.name))
        cursor = nextCursor
      } while (cursor !== undefined)
      return all as ReadonlyArray<string>
    }),
    /** What it could not do is a failure too. */
    call: Effect.fnUntraced(function*(tool: string, given: object) {
      const { content, isError } = yield* ask(Result, "tools/call", { name: tool, arguments: given })
      const text = content.map((one) => one.text ?? "").join("\n")
      if (isError === true) return yield* failed(`\`${tool}\`: ${text}`)
      return { text, content }
    })
  }
})
