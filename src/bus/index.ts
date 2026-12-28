import { Clock, Effect, Layer, Schema, Stream } from "effect"
import { dirname, join } from "node:path"
import { Place } from "../core/program/place.ts"
import { Bus, OtherText } from "../core/services/bus.ts"
import type { BusEvent } from "../core/services/bus.ts"
import { Files } from "../core/services/platform.ts"
import { Store } from "../core/services/store.ts"
import type { ProjectStore } from "../core/services/store.ts"
import { down, good, makeClient } from "./client.ts"
import { arrive } from "./inbox.ts"
import { makeLog } from "./log.ts"
import { logFolder, oldLogs, serverOf, urlOf } from "./server.ts"
import { showTasks } from "./tasks.ts"
import { look, page, postOf, put } from "./wire.ts"

/** How long the board holds a read for something new. It looks again less and less often in one read, so a short one is quicker. */
const wait = 1

export const makeBus = Effect.fnUntraced(function*(store: ProjectStore, files: Files["Service"], project: string) {
  const client = makeClient(store, files, project)
  const { ask, overStarts } = client
  const log = yield* makeLog(store, client)

  const post: Bus["Service"]["post"] = (one) =>
    overStarts(Effect.gen(function*() {
      const done = yield* put(client, yield* log.settled, one)
      if (done._tag === "Posted") return done.bus_id
      return yield* done._tag === "OtherText" ? new OtherText({ id: one.id }) : down(`it does not take the message ${one.id}: ${done.says}`)
    }))

  const find: Bus["Service"]["find"] = (id) =>
    overStarts(Effect.gen(function*() {
      const message = yield* look(client, yield* client.connection, id)
      return message === undefined ? undefined : postOf(message)
    }))

  const next = (after: number) => overStarts(Effect.flatMap(client.connection, (connection) => page(client, connection, after, wait)))

  const read: Bus["Service"]["read"] = (after) =>
    Stream.unfold(after, (position) =>
      Effect.map(next(position), ({ end, events }) =>
        [events.map(({ message, position: at }): BusEvent => ({ position: at, post: message && postOf(message) })), end] as const)).pipe(
      Stream.flatMap((events) => Stream.fromIterable(events))
    )

  const receive = Effect.gen(function*() {
    let held: { readonly token: string; readonly cursor: Effect.Success<ReturnType<typeof arrive>> } | undefined
    const step = Effect.gen(function*() {
      const connection = yield* log.settled
      const cursor = (held?.token === connection.token ? held.cursor : undefined) ?? (yield* store.row("bus_cursor", {}))
      if (cursor === undefined) return yield* down("its cursor is not in the store")
      const found = yield* page(client, connection, cursor.position, wait)
      held = { token: connection.token, cursor: yield* arrive(store, found, cursor) }
    })
    return yield* Effect.forever(overStarts(step))
  })

  /** Where the walk of `health` goes, so that in time it reads all the log. */
  let walked = 0
  const health = overStarts(Effect.gen(function*() {
    const connection = yield* client.connection
    yield* ask(connection, "GET", "/events?last=100").pipe(Effect.flatMap(good(Schema.Unknown)))
    const { end, events } = yield* page(client, connection, walked)
    walked = events.length === 0 ? 0 : end
  }))

  /** Only a refused connection says that nobody is there. */
  const isStopped = Effect.gen(function*() {
    const port = yield* client.port
    if (port === undefined) return true
    return yield* Effect.tryPromise({
      try: (signal) => fetch(urlOf(port), { signal }).then(() => false),
      catch: (error) => (error as { readonly cause?: { readonly code?: string } }).cause?.code === "ECONNREFUSED"
    }).pipe(Effect.catch(Effect.succeed), Effect.timeoutOrElse({ duration: "5 seconds", orElse: () => Effect.succeed(false) }))
  })

  const newLog = Effect.gen(function*() {
    if (!(yield* isStopped)) return yield* down("its server has to be stopped before its log is moved")
    const from = logFolder(project)
    if ((yield* files.info(from)) === undefined) return
    const now = new Date(yield* Clock.currentTimeMillis).toISOString().replaceAll(":", "-")
    const to = join(oldLogs(project), now)
    yield* files.makeFolder(dirname(to), 0o700)
    yield* files.rename(from, to)
    walked = 0
  }).pipe(Effect.catchTag("FileFailed", (error) => Effect.fail(down(error.message))))

  return Bus.of({
    server: serverOf(project),
    post,
    find,
    read,
    deliver: log.deliver,
    receive,
    recover: log.recover,
    health,
    newLog,
    showTasks: (tasks) => overStarts(Effect.flatMap(log.settled, (connection) => showTasks(client, connection, tasks)))
  })
})

/** Over the store that the caller has: the messages and the cursor are written in it. */
export const layer = Layer.effect(
  Bus,
  Effect.gen(function*() {
    const { path } = yield* (yield* Place).project
    return yield* makeBus(yield* Store, yield* Files, path)
  })
)
