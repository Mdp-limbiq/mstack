import { Effect, Option, Schema } from "effect"
import { BoardPost } from "../core/schema/board.ts"
import type { Unavailable } from "../core/schema/errors.ts"
import { canonical } from "../core/schema/hash.ts"
import type { OutboxRow } from "../core/schema/tables/index.ts"
import type { Answer, Client, Connection } from "./client.ts"
import { codeOf, down, good, saysOf } from "./client.ts"
import { asOnBoard, fromBoard } from "./words.ts"

// A message as the package has it. Its own `id` is a position in the log. The one that we give is only for not posting
// twice and for `GET /posts/<id>`: no message that is read has it. So it travels in a label too, with the one it answers.

const Labels = Schema.Record(Schema.String, Schema.String)
export const Message = Schema.Struct({ id: Schema.String, channel: Schema.String, text: Schema.String, labels: Labels })
export type Message = typeof Message.Type
export const One = Schema.Struct({ message: Message })

/** What is on the board and is not a message between roles. */
export const ownKinds = { generation: "mstack.generation", task: "mstack.task" } as const

/** Comparing labels also works for kinds that can no longer be sent. */
type Labelled = Pick<BoardPost, "id" | "re"> & { readonly labels: Readonly<Record<string, string>> }

export const labelsOf = ({ id, labels, re }: Labelled): Readonly<Record<string, string>> => ({
  ...labels,
  id,
  ...(re === undefined ? {} : { reply_to: re })
})

/** Undefined for what no program of mstack could have written. A reply is in the channel of what it answers. */
export const postOf = ({ channel, labels, text }: Message): BoardPost | undefined => {
  const { id, reply_to, ...rest } = labels
  const post = { id, channel, text: fromBoard(text), labels: rest, ...(reply_to === undefined ? {} : { re: reply_to }) }
  return Option.getOrUndefined(Schema.decodeUnknownOption(BoardPost)(post))
}

export const postOfRow = <K extends string>(row: Omit<OutboxRow, "kind"> & { readonly kind: K }, text: string) => ({
  id: row.message,
  channel: row.channel,
  ...(row.reply_to === null ? {} : { re: row.reply_to }),
  text,
  labels: {
    from: row.from_address,
    to: row.address,
    kind: row.kind,
    subject: row.subject,
    wakes: row.wakes,
    ...(row.copy_to === null ? {} : { copy_to: row.copy_to })
  }
})

export const isThat = (message: Message, post: BoardPost): boolean =>
  message.text === asOnBoard(post.text) && hasLabels(message, post)

export const hasLabels = (message: Message, post: Labelled): boolean => canonical(message.labels) === canonical(labelsOf(post))

/** By the id that we gave it. */
export const look = (client: Client, connection: Connection, id: string): Effect.Effect<Message | undefined, Unavailable> =>
  client.ask(connection, "GET", `/posts/${encodeURIComponent(id)}`).pipe(
    Effect.flatMap((answer) =>
      codeOf(answer) === "post_not_found" ? Effect.succeed(undefined) : Effect.map(good(One)(answer), ({ message }) => message)
    )
  )

export type Posted =
  | { readonly _tag: "Posted"; readonly bus_id: string }
  /** The board has that id with something else. It answers success, with what it had. */
  | { readonly _tag: "OtherText"; readonly bus_id: string }
  /** The board will never take it, and says why. */
  | { readonly _tag: "Refused"; readonly says: string }

const isRefusal = ({ status }: Answer): boolean => status === 400 || status === 404 || status === 413

/** The same id twice is one message. */
export const put = Effect.fnUntraced(function*(client: Client, connection: Connection, post: BoardPost) {
  const send = (where: { readonly channel: string } | { readonly re: string }) =>
    client.ask(connection, "POST", "/messages", {
      body: { id: post.id, text: asOnBoard(post.text), labels: labelsOf(post), ...where }
    })
  const compare = (message: Message): Posted => ({ _tag: isThat(message, post) ? "Posted" : "OtherText", bus_id: message.id })

  // What it answers may be of a log that is no longer there. It is then the first of its thread
  const answered = post.re === undefined ? undefined : yield* look(client, connection, post.re)
  const answer = yield* send(answered === undefined ? { channel: post.channel } : { re: answered.id })
  if (codeOf(answer) === "duplicate_id") {
    // The same id in another place: also the same message, sent before with what it answers and now without it
    const message = yield* look(client, connection, post.id)
    return message === undefined ? yield* down(saysOf(answer)) : compare(message)
  }
  if (isRefusal(answer)) return { _tag: "Refused", says: saysOf(answer) } satisfies Posted as Posted
  return compare((yield* good(One)(answer)).message)
})

// ---------------------------------------------------------------- the feed

const Event = Schema.Struct({
  cursor: Schema.FiniteFromString,
  type: Schema.String,
  payload: Schema.Unknown,
  message: Schema.optionalKey(Schema.NullOr(Schema.Unknown))
})
const Page = Schema.Struct({ events: Schema.Array(Event), cursor: Schema.FiniteFromString })

export interface FeedEvent {
  readonly position: number
  /** Only of the event that says that it was posted. */
  readonly message: Message | undefined
  /** It is the text of a task of ours. The board says which posts are tasks: its label alone could be of anybody. */
  readonly isTask: boolean
}

export interface FeedPage {
  readonly events: ReadonlyArray<FeedEvent>
  /** The last thing that it looked at. After a position that the log does not have, the end of the log. */
  readonly end: number
}

/**
 * What came after a position, up to 200 at once. With `wait`, it holds that many seconds for the first one. What says that
 * a post is a task is the event that comes next, and the page may have ended before it. Then that post is of the next page,
 * and when nothing else came it is asked again: one that is still alone after a second was never a task.
 */
export const page = Effect.fnUntraced(function*(client: Client, connection: Connection, after: number, wait = 0) {
  const all = yield* ask(client, connection, after, wait)
  if (!endsInTask(all)) return all
  if (all.events.length > 1) return { end: all.events.at(-2)!.position, events: all.events.slice(0, -1) } satisfies FeedPage
  yield* Effect.sleep("1 second")
  const again = yield* ask(client, connection, after, 0)
  return endsInTask(again) && again.events.length > 1
    ? { end: again.events.at(-2)!.position, events: again.events.slice(0, -1) } satisfies FeedPage
    : again
})

const saysTask = (message: Message | undefined): boolean => message?.labels["kind"] === ownKinds.task
const endsInTask = ({ events }: FeedPage): boolean => saysTask(events.at(-1)?.message) && events.at(-1)?.isTask === false

const ask = (client: Client, connection: Connection, after: number, wait: number): Effect.Effect<FeedPage, Unavailable> =>
  client.ask(connection, "GET", `/events?after=${after}${wait === 0 ? "" : `&wait=${wait}`}`, { wait }).pipe(
    Effect.flatMap(good(Page)),
    Effect.map(({ cursor, events }) => {
      const tasks = new Set(events.flatMap(({ payload, type }) => type === "task.created" ? [(payload as { readonly id?: string }).id] : []))
      const all = events.map(({ cursor: position, message, type }): FeedEvent => {
        const posted = type === "message.posted" ? Option.getOrUndefined(Schema.decodeUnknownOption(Message)(message)) : undefined
        return { position, message: posted, isTask: saysTask(posted) && tasks.has(posted?.id) }
      })
      return { end: cursor, events: all }
    })
  )
