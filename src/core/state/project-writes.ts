import { Effect, Schema } from "effect"
import type { SqlClient } from "effect/sql"
import { randomUUID } from "node:crypto"
import { changeChannel, Channel } from "../schema/board.ts"
import { decodeWith } from "../schema/codec.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import { eventData, MessageEvent } from "../schema/events.ts"
import { Uuid } from "../schema/ids.ts"
import { printMessageBody, refuseMessageText } from "../schema/message-text.ts"
import { mayTravel, MessageKind, messageKinds } from "../schema/messages.ts"
import { AlreadyKept } from "../services/call-log.ts"
import type { KeptText, NewMessage, ProjectTables, ProjectWrites, Writes } from "../services/store.ts"
import { storeFailed } from "./failed.ts"
import type { rowsOf } from "./rows.ts"

// What a transaction of a project writes besides rows: an event, a message, an intent, and the result of its call.

interface Needs {
  readonly path: string
  readonly sql: SqlClient.SqlClient
  readonly encodeAll: ReturnType<typeof rowsOf>["encodeAll"]
  /** Keeps the text of a message inside its transaction. Its file is written after. */
  readonly leaveText: (text: string) => Effect.Effect<KeptText, Unavailable>
  readonly readText: ProjectWrites["readText"]
}

type DataSchema = Schema.Codec<unknown, Schema.Json>
const readKind = decodeWith(MessageKind, "message-schema")
const dataOf = (kind: string): DataSchema => {
  const named: Readonly<Record<string, unknown>> = eventData
  return (named[kind] ?? (kind in messageKinds ? MessageEvent : Schema.Json)) as DataSchema
}

const channelOf = ({ change, from, to }: NewMessage): Channel =>
  change !== undefined
    ? changeChannel(change)
    : Channel.make(from === "controller" || to === "controller" ? "owner" : "project")

export const projectWrites = ({ encodeAll, leaveText, path, readText, sql }: Needs) => (tx: Writes<ProjectTables>): ProjectWrites => {
  const failed = storeFailed(path)

  /** What happened is not written again. */
  const notEvent = <F extends (table: never, ...rest: never) => Effect.Effect<unknown, Unavailable>>(write: F): F =>
    ((table: string, ...rest: ReadonlyArray<unknown>) =>
      table === "event"
        ? Effect.fail(new Unavailable({ needs: path, says: "`event` is only added to" }))
        : (write as unknown as (...all: ReadonlyArray<unknown>) => Effect.Effect<unknown, Unavailable>)(table, ...rest)) as unknown as F

  const event: ProjectWrites["event"] = ({ actor, data, kind, subject }) =>
    Effect.gen(function*() {
      const encoded = yield* Schema.encodeUnknownEffect(dataOf(kind))(data)
      const row = yield* encodeAll("event", { at: tx.at, actor, kind, subject, data: encoded })
      const [made] = yield* sql<{ seq: number }>`insert into event ${sql.insert(row).returning("seq")}`
      return made!.seq
    }).pipe(Effect.mapError(failed))

  const send: ProjectWrites["send"] = (message) =>
    Effect.gen(function*() {
      const { body, copy_to = null, from, reply_to = null, subject, to } = message
      const kind = yield* Effect.fromResult(readKind(message.kind))
      if (message.id !== undefined && (yield* tx.row("outbox", { message: message.id })) !== undefined) return message.id
      if (!mayTravel(kind, from, to)) {
        return yield* new Refused({
          rule: "message-route",
          says: `a \`${kind}\` does not go from ${from} to ${to}`,
          satisfy: "Check the sender and recipient for this kind in src/core/schema/messages.ts"
        })
      }
      const text = yield* Effect.fromResult(printMessageBody(kind, body as never))
      // Before it is kept: a key is not left on the disk
      const refused = refuseMessageText(text)
      if (refused !== undefined) return yield* refused
      const kept = yield* leaveText(text)
      const id = message.id ?? Uuid.make(randomUUID())
      yield* tx.insert("outbox", {
        message: id,
        channel: channelOf(message),
        from_address: from,
        address: to,
        copy_to,
        kind,
        subject: subject as never,
        reply_to,
        wakes: messageKinds[kind].wakes(body as never, to),
        body_path: kept.path as never,
        body_sha256: kept.sha256,
        posted_at: null,
        bus_id: null
      })
      yield* event({ actor: from, kind, subject, data: { message: id } } as never)
      return id
    })

  return {
    ...tx,
    put: notEvent(tx.put),
    update: notEvent(tx.update),
    remove: notEvent(tx.remove),
    event,
    send,
    readText,
    intend: ({ data, id = Uuid.make(randomUUID()), kind, subject }) =>
      Effect.as(tx.insert("intent", { id, kind, subject, data, at: tx.at, done_at: null }), id),
    settle: Effect.fnUntraced(function*(id) {
      if ((yield* tx.update("intent", { id, done_at: null }, { done_at: tx.at })) > 0) return
      if ((yield* tx.row("intent", { id })) === undefined) {
        return yield* new Unavailable({ needs: path, says: `there is no intent ${id}` })
      }
    }),
    keepCall: Effect.fnUntraced(function*(call) {
      const known = yield* tx.row("call", { request_id: call.request_id })
      if (known !== undefined && known.output !== null) return yield* new AlreadyKept({ request_id: call.request_id })
      yield* tx.put("call", { ...call, at: tx.at })
    })
  }
}
