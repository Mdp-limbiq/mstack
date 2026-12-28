import { Effect, Schema } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import type { Files } from "../core/services/platform.ts"
import type { ProjectStore } from "../core/services/store.ts"
import { readToken, urlOf } from "./server.ts"

// HTTP with the board. It never goes through `vb`, that without an address would write in the cloud of its maker.

/** One start of the server: each one has its own token, so another token is another start. */
export interface Connection {
  readonly port: number
  readonly token: string
}

export interface Answer {
  readonly status: number
  readonly body: unknown
}

export const down = (says: string) => new Unavailable({ needs: "the bus", says })

/** The package sets no limit, and a connection that hangs gives no error. */
const margin = 5

const Problem = Schema.Struct({ error: Schema.Struct({ code: Schema.String, message: Schema.String }) })
const isProblem = Schema.is(Problem)
export const codeOf = ({ body }: Answer): string => isProblem(body) ? body.error.code : ""
export const saysOf = ({ body, status }: Answer): string => isProblem(body) ? body.error.message : `it answered ${status}`

/** The cause of a failed `fetch` is the one that says something, such as ECONNREFUSED. */
const why = (error: unknown): string => {
  const { cause, message } = error as { readonly cause?: { readonly code?: string }; readonly message: string }
  return cause?.code ?? message
}

export const makeClient = (store: ProjectStore, files: Files["Service"], project: string) => {
  let known: Connection | undefined

  const port = Effect.gen(function*() {
    const row = yield* store.row("service", { name: "bus" })
    return row?.port ?? undefined
  })

  const connection = Effect.gen(function*() {
    if (known !== undefined) return known
    const at = yield* port
    if (at === undefined) return yield* down("it has no port yet: the supervisor chooses it at its first start")
    known = { port: at, token: yield* readToken(files, project, at) }
    return known
  })

  /** Any answer less a 401 and what is of the server itself. After those two, whoever asks next reads the token again. */
  const ask = (
    { port, token }: Connection,
    method: "GET" | "POST",
    path: string,
    more: { readonly body?: object; readonly wait?: number } = {}
  ): Effect.Effect<Answer, Unavailable> => {
    const { body, wait = 0 } = more
    const seconds = wait + margin
    return Effect.tryPromise({
      try: async (signal) => {
        const response = await fetch(urlOf(port) + path, {
          method,
          signal,
          headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
          ...(body === undefined ? {} : { body: JSON.stringify(body) })
        })
        return { status: response.status, body: await response.json() as unknown }
      },
      catch: (error) => down(why(error))
    }).pipe(
      Effect.timeoutOrElse({ duration: `${seconds} seconds`, orElse: () => Effect.fail(down(`it did not answer in ${seconds} seconds`)) }),
      Effect.flatMap((answer) =>
        answer.status === 401 || answer.status >= 500 ? Effect.fail(down(saysOf(answer))) : Effect.succeed(answer)
      ),
      Effect.tapError(() => Effect.sync(() => known = undefined))
    )
  }

  /** Runs it once more when it failed and the server is another one since: a start in the middle is not an error. */
  const overStarts = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<A, E | Unavailable, R> =>
    Effect.gen(function*() {
      const before = yield* connection
      return yield* work.pipe(
        Effect.catch((error) =>
          Effect.flatMap(Effect.option(connection), (now) =>
            now._tag === "Some" && now.value.token !== before.token ? work : Effect.fail(error))
        )
      )
    })

  return { port, connection, ask, overStarts }
}
export type Client = ReturnType<typeof makeClient>

/** What was asked for, when nothing but a 2xx has sense. */
export const good = <A>(schema: Schema.Codec<A, unknown>) => (answer: Answer): Effect.Effect<A, Unavailable> =>
  answer.status >= 300
    ? Effect.fail(down(saysOf(answer)))
    : Schema.decodeUnknownEffect(schema)(answer.body).pipe(
      Effect.mapError((error) => down(`it answered something else: ${String(error)}`))
    )
