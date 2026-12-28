import { Clock, Context, Effect, Layer, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { arrive } from "../../src/bus/inbox.ts"
import { labelsOf, postOfRow } from "../../src/bus/wire.ts"
import type { BoardPost } from "../../src/core/schema/board.ts"
import { Unavailable } from "../../src/core/schema/errors.ts"
import { Time } from "../../src/core/schema/ids.ts"
import type { OutboxRow } from "../../src/core/schema/tables/index.ts"
import { Bus, OtherText } from "../../src/core/services/bus.ts"
import type { ChangeTask } from "../../src/core/services/bus.ts"
import { Store } from "../../src/core/services/store.ts"

// The bus in memory, over the store that it is given, for the pieces that are not `src/bus`: that one is tried against
// the real package. It loses nothing by itself, so `Board` is there to make it fail.

/** What a test does to the board, and what it sees in it. */
export class Board extends Context.Service<Board, {
  /** Everything that was posted, in order. */
  readonly posts: () => ReadonlyArray<BoardPost>
  readonly tasks: () => ReadonlyArray<ChangeTask>
  /** Nothing answers, and whoever reads gets the error. */
  readonly stop: Effect.Effect<void>
  readonly start: Effect.Effect<void>
  /** The next post is kept, and whoever sent it gets an error. */
  readonly loseNextAnswer: Effect.Effect<void>
  /** The computer lost power, and the last posts with it. Whoever reads gets the error. */
  readonly forgetLast: (count: number) => Effect.Effect<void>
  /** Posts past the store, as a program that found the token would. */
  readonly postFromOutside: (post: BoardPost) => Effect.Effect<void>
}>()("test/Board") {}

const minutes = 60_000

const make = Effect.gen(function*() {
  const store = yield* Store
  let log: Array<BoardPost> = []
  let generation: string = randomUUID()
  let tasks: ReadonlyArray<ChangeTask> = []
  let isOn = true
  let losesAnswer = false
  let cuts = 0
  const looking = new Set<() => void>()

  const down = (says: string) => new Unavailable({ needs: "the bus in memory", says })
  const answers = Effect.suspend(() => isOn ? Effect.void : Effect.fail(down("it does not answer")))
  const tell = () => {
    for (const look of [...looking]) look()
  }
  const add = (post: BoardPost) => {
    log.push(post)
    tell()
  }
  const time = (at: number) => Time.make(new Date(at).toISOString())

  const post = (one: BoardPost) =>
    Effect.gen(function*() {
      yield* answers
      const known = log.find(({ id }) => id === one.id)
      if (known !== undefined && known.text !== one.text) return yield* new OtherText({ id: one.id })
      if (known === undefined) add(one)
      if (losesAnswer) {
        losesAnswer = false
        return yield* down("the connection broke before the answer")
      }
      return `board-${one.id}`
    })

  /** Ends when there is something after a position, or when it stops. */
  const untilAfter = (position: number) =>
    Effect.callback<void, Unavailable>((resume) => {
      const before = cuts
      const look = () => {
        if (isOn && cuts === before && log.length <= position) return
        looking.delete(look)
        resume(cuts === before ? Effect.void : Effect.fail(down("the computer lost power")))
      }
      looking.add(look)
      look()
      return Effect.sync(() => looking.delete(look))
    }).pipe(Effect.andThen(answers))

  const read = (after: number) =>
    Stream.unfold(after, (position) =>
      Effect.map(untilAfter(position), () => [{ position: position + 1, post: log[position] }, position + 1] as const))

  const textOf = (row: { readonly body_path: string; readonly body_sha256: OutboxRow["body_sha256"] }) =>
    store.readText({ path: row.body_path, sha256: row.body_sha256 }).pipe(
      Effect.catchTag("FileFailed", (error) => Effect.fail(down(error.message)))
    )

  /** As they were sent, so that a channel reads in order. A row of `outbox` has no hour: its event has the place. */
  const asSent = Effect.fnUntraced(function*(rows: ReadonlyArray<OutboxRow>) {
    const events = yield* store.rows("event", { kind: { in: [...new Set(rows.map(({ kind }) => kind))] } }, { order: ["seq"] })
    const places = new Map(events.map(({ data, seq }) => [(data as { readonly message?: string }).message, seq]))
    return [...rows].sort((a, b) => places.get(a.message)! - places.get(b.message)!)
  })

  const deliver = Effect.gen(function*() {
    const rows = yield* asSent(yield* store.rows("outbox", { bus_id: null }))
    for (const row of rows) {
      const bus_id = yield* post(postOfRow(row, yield* textOf(row)))
      yield* store.transaction((tx) => tx.update("outbox", { message: row.message }, { bus_id, posted_at: tx.at }))
    }
    return rows.length
  })

  /** The cursor of this log. One that the cut left past the end would skip what now takes those positions. */
  const cursorNow = Effect.gen(function*() {
    const kept = yield* store.row("bus_cursor", {})
    const position = kept?.generation === generation ? Math.min(kept.position, log.length) : 0
    const now = { generation, position }
    if (kept?.generation !== generation || kept.position !== position) yield* store.transaction((tx) => tx.put("bus_cursor", now))
    return now
  })

  const receive = Effect.gen(function*() {
    let cursor = yield* cursorNow
    while (true) {
      yield* untilAfter(cursor.position)
      const position = cursor.position + 1
      const post = log[cursor.position]!
      const message = { id: String(position), channel: post.channel, text: post.text, labels: labelsOf(post) }
      cursor = (yield* arrive(store, { events: [{ position, message, isTask: false }], end: position }, cursor)) ?? (yield* cursorNow)
    }
  })

  const recover = Effect.gen(function*() {
    yield* answers
    const isSameLog = (yield* store.row("bus_cursor", {}))?.generation === generation
    if (isSameLog) yield* cursorNow
    const last = yield* store.row("outbox", { posted_at: { not: null } }, { order: ["-posted_at"] })
    // Before the last post, and not before now: the computer may have been off for longer
    const until = Math.min(Date.parse(last?.posted_at ?? "") || Infinity, yield* Clock.currentTimeMillis)
    const posted = isSameLog
      ? yield* store.rows("outbox", { bus_id: { not: null }, posted_at: { after: time(until - 10 * minutes) } })
      : yield* store.rows("outbox", { bus_id: { not: null } })
    for (const row of yield* asSent(posted)) {
      const arrived = yield* store.rows("inbox", { message: row.message })
      if (arrived.length > 0 && arrived.every(({ state }) => state === "done" || state === "dropped")) continue
      yield* post(postOfRow(row, yield* textOf(row)))
    }
    if (!isSameLog) yield* cursorNow
    yield* deliver
  })

  const bus = Bus.of({
    // A program that stays, so that whoever owns the process has one to watch and to end.
    server: () => ({ program: process.execPath, args: ["-e", "setInterval(() => {}, 1e9)"], env: {} }),
    post,
    find: (id) => Effect.map(answers, () => log.find((one) => one.id === id)),
    read,
    deliver,
    receive,
    recover,
    health: answers,
    newLog: Effect.suspend(() => {
      if (isOn) return Effect.fail(down("it has to be stopped first"))
      log = []
      generation = randomUUID()
      return Effect.void
    }),
    showTasks: (all) =>
      Effect.map(answers, () => {
        tasks = all
      })
  })

  const board = Board.of({
    posts: () => log,
    tasks: () => tasks,
    stop: Effect.sync(() => {
      isOn = false
      tell()
    }),
    start: Effect.sync(() => {
      isOn = true
    }),
    loseNextAnswer: Effect.sync(() => {
      losesAnswer = true
    }),
    forgetLast: (count) =>
      Effect.sync(() => {
        log = log.slice(0, Math.max(0, log.length - count))
        cuts += 1
        tell()
      }),
    postFromOutside: (one) => Effect.sync(() => add(one))
  })

  return Context.make(Bus, bus).pipe(Context.add(Board, board))
})

export const layerBus = Layer.effectContext(make)
