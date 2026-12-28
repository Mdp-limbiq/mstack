import { Clock, Effect, Ref, Semaphore } from "effect"
import { randomUUID } from "node:crypto"
import { Time } from "../core/schema/ids.ts"
import type { OutboxRow } from "../core/schema/tables/index.ts"
import type { ProjectStore } from "../core/services/store.ts"
import type { Client, Connection } from "./client.ts"
import { good } from "./client.ts"
import { givenUp, postRows } from "./outbox.ts"
import { look, One, ownKinds, page } from "./wire.ts"

// Whether the log is the one that we knew, and what it lost.

const lookBack = 10 * 60_000

/**
 * Each log starts with a message that has a random generation. The board answers a second post of one id with the text of
 * the first one, so this reads it, or writes it when the log has none.
 */
const generationOf = (client: Client, connection: Connection) =>
  client.ask(connection, "POST", "/messages", {
    body: { id: ownKinds.generation, channel: "project", text: randomUUID(), labels: { kind: ownKinds.generation } }
  }).pipe(Effect.flatMap(good(One)), Effect.map(({ message }) => message.text))

export const makeLog = Effect.fnUntraced(function*(store: ProjectStore, client: Client) {
  /** The token of the start of the server whose log was looked at. */
  const recovered = yield* Ref.make<string | undefined>(undefined)
  const alone = yield* Semaphore.make(1)

  const waiting = store.rows("outbox", { bus_id: null })

  /** The ones that were posted and that somebody who gets them did not handle yet: the board has to have them. */
  const needed = Effect.fnUntraced(function*(after?: Time) {
    const rows = yield* store.rows("outbox", { bus_id: { not: null }, ...(after === undefined ? {} : { posted_at: { after } }) })
    const out = yield* givenUp(store)
    const states = Map.groupBy(yield* store.rows("inbox"), ({ message }) => message)
    const isOver = ({ message }: OutboxRow) =>
      out.has(message) || (states.get(message)?.every(({ state }) => state === "done" || state === "dropped") ?? false)
    return rows.filter((row) => !isOver(row))
  })

  /**
   * What a cut of power took away: the board does not wait for the disk, so its last writes may be missing. The ten
   * minutes are before the last post, and not before now, because the computer may have been off for longer.
   */
  const lostFrom = Effect.fnUntraced(function*(connection: Connection) {
    const last = yield* store.row("outbox", { posted_at: { not: null } }, { order: ["-posted_at"] })
    if (last === undefined || last.posted_at === null) return []
    const until = Math.min(Date.parse(last.posted_at), yield* Clock.currentTimeMillis)
    const since = Time.make(new Date(until - lookBack).toISOString())
    return yield* Effect.filter(yield* needed(since), (row) => Effect.map(look(client, connection, row.message), (found) => found === undefined))
  })

  const recoverFrom = Effect.fnUntraced(function*(connection: Connection) {
    const generation = yield* generationOf(client, connection)
    const cursor = yield* store.row("bus_cursor", {})
    if (cursor?.generation === generation) {
      // The positions that the cut took away are given again to what is posted next: a cursor after the end would skip it
      const { end } = yield* page(client, connection, cursor.position)
      if (end < cursor.position) {
        yield* store.transaction((tx) => tx.update("bus_cursor", { generation }, { position: end }))
      }
      yield* postRows(store, client, connection, [...yield* lostFrom(connection), ...yield* waiting])
    } else {
      yield* postRows(store, client, connection, [...yield* needed(), ...yield* waiting], { isNewLog: true })
      // After the posts: a cut before this line does all of it again, and the board takes each id once
      yield* store.transaction((tx) =>
        Effect.andThen(tx.remove("bus_cursor", {}), tx.insert("bus_cursor", { generation, position: 0 }))
      )
    }
  })

  const recoverNow = Effect.gen(function*() {
    const connection = yield* client.connection
    yield* recoverFrom(connection).pipe(
      // It went on after the one that has another text, so the log was looked at
      Effect.catchTag("OtherText", (error) => Effect.andThen(Ref.set(recovered, connection.token), Effect.fail(error)))
    )
    yield* Ref.set(recovered, connection.token)
    return connection
  })

  const isReady = Effect.gen(function*() {
    const connection = yield* client.connection
    return (yield* Ref.get(recovered)) === connection.token ? connection : undefined
  })

  /** The connection, once this start of the server was looked at. Nothing is posted or received before that. */
  const ready = Effect.gen(function*() {
    return (yield* isReady) ?? (yield* alone.withPermit(Effect.gen(function*() {
      return (yield* isReady) ?? (yield* recoverNow)
    })))
  })

  const recover = client.overStarts(alone.withPermit(Effect.asVoid(recoverNow)))

  const deliver = client.overStarts(
    Effect.gen(function*() {
      const connection = yield* ready
      return yield* alone.withPermit(Effect.flatMap(waiting, (rows) => postRows(store, client, connection, rows)))
    })
  )

  /** The same for what is not a post of `outbox`: a message that has another text was flagged, and is not its fault. */
  const settled = Effect.catchTag(ready, "OtherText", () => client.connection)

  return { settled, recover, deliver }
})
export type Log = Effect.Success<ReturnType<typeof makeLog>>
