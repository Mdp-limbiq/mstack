import { Context, Effect, Redacted, Schedule, Schema } from "effect"
import { join } from "node:path"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Files } from "../services/platform.ts"

// Where a signature goes. The address is in the same closed file as the token, so nobody that may write the project can send
// the token to another place.

/** One request. Implemented in `src/platform/post.ts`. */
export class Post extends Context.Service<Post, {
  /** Its status. It follows no other address, and what fails says nothing of the request. */
  readonly send: (request: {
    readonly url: string
    readonly headers: Readonly<Record<string, string>>
    readonly body: string
  }) => Effect.Effect<number, Unavailable>
}>()("mstack/Post") {}

export const sendingPath = (mstackHome: string, project: string): string => join(mstackHome, "keys", `release-${project}`)

const isLoopback = (url: URL) => url.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname)
const Address = Schema.String.pipe(Schema.check(Schema.makeFilter(
  (text) => URL.canParse(text) && (new URL(text).protocol === "https:" || isLoopback(new URL(text))),
  { expected: "an address of https" }
)))
const Sending = Schema.fromJsonString(Schema.Struct({
  url: Address,
  headers: Schema.Record(Schema.String, Schema.String),
  /** What the other side takes. `{approval}` and `{environment}` are filled in, in any text of it. */
  body: Schema.Json
}))
type Sending = typeof Sending.Type

const fill = (value: Schema.Json, parts: Readonly<Record<string, string>>): Schema.Json => {
  if (typeof value === "string") return value.replaceAll(/\{([a-z]+)\}/g, (all, name: string) => parts[name] ?? all)
  if (Array.isArray(value)) return value.map((one) => fill(one, parts))
  return value !== null && typeof value === "object" ? Object.fromEntries(Object.entries(value).map(([key, one]) => [key, fill(one, parts)])) : value
}

/** The file of the token of a project, or undefined when it does not release from the chat. Nothing that is said has any of it. */
export const readSending = Effect.fnUntraced(function*(project: string) {
  const path = sendingPath((yield* Place).mstackHome, project)
  const text = yield* (yield* Files).readSecret(path)
  if (text === undefined) return undefined
  return yield* Schema.decodeEffect(Sending)(Redacted.value(text)).pipe(
    Effect.map(Redacted.make),
    Effect.mapError(() => new Unavailable({ needs: path, says: "it is not as `guidance/templates/release-workflow.md` writes it: `url`, `headers` and `body`, in JSON" }))
  )
})

/** Whether it is there, for who only wants to know that. */
export const releasesFromChat = Effect.fnUntraced(function*(project: string) {
  return (yield* (yield* Files).info(sendingPath((yield* Place).mstackHome, project))) !== undefined
})

const tries = 3

/** Sends it, and again when there is no answer: it has the same nonce, so the other side takes it once. */
export const sendApproval = Effect.fnUntraced(function*(sending: Redacted.Redacted<Sending>, approval: string, environment: string) {
  const { body, headers, url } = Redacted.value(sending)
  const { host } = new URL(url)
  const { send } = yield* Post
  const status = yield* send({ url, headers, body: JSON.stringify(fill(body, { approval, environment })) }).pipe(
    Effect.flatMap((status) => status === 429 || status >= 500 ? Effect.fail(new Unavailable({ needs: host, says: `it answered ${status}` })) : Effect.succeed(status)),
    Effect.retry({ times: tries - 1, schedule: Schedule.spaced("2 seconds") })
  )
  if (status >= 200 && status < 300) return
  return yield* new Unavailable({
    needs: host,
    says: `it did not take the approval: it answered ${status}${status === 401 || status === 403 ? ". The token of the file is not good any more, or may not start that workflow" : ""}`
  })
})
