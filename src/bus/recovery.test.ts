import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Schedule } from "effect"
import { closeSync, cpSync, existsSync, openSync, readdirSync, readFileSync, rmSync, statSync, writeSync } from "node:fs"
import { join } from "node:path"
import { Unavailable } from "../core/schema/errors.ts"
import { Time } from "../core/schema/ids.ts"
import type { Uuid } from "../core/schema/ids.ts"
import { Files } from "../core/services/platform.ts"
import { Store } from "../core/services/store.ts"
import type { ProjectStore } from "../core/services/store.ts"
import { arrived, directed, forwarder, layerParts, realBoard, send } from "./fixtures/real-board.ts"
import type { RealBoard } from "./fixtures/real-board.ts"
import { arrive } from "./inbox.ts"
import { makeBus } from "./index.ts"
import { oldLogs } from "./server.ts"
import { labelsOf, postOfRow } from "./wire.ts"

/** What the two fibers of the supervisor do: they go on when the board does not answer. */
const relay = Effect.fnUntraced(function*({ bus, store }: RealBoard) {
  const onlyDown = <A, E extends { readonly _tag: string }, R>(work: Effect.Effect<A, E, R>) =>
    Effect.retry(work, { while: ({ _tag }) => _tag === "Unavailable", schedule: Schedule.spaced("10 millis") })
  yield* Effect.forkScoped(onlyDown(store.waitFor(Effect.as(bus.deliver, undefined))))
  yield* Effect.forkScoped(onlyDown(bus.receive))
})

/** The texts of `inbox`, as the messages were sent. */
const inboxTexts = Effect.gen(function*() {
  const store = yield* Store
  const rows = yield* store.rows("inbox")
  const texts = yield* Effect.forEach(rows, ({ body_path: path, body_sha256: sha256 }) => store.readText({ path, sha256 }))
  return texts.sort()
})

const textsOf = (board: RealBoard) => Effect.map(board.onBoard, (all) => all.map(({ text }) => text))
const number = (index: number) => `number ${String(index).padStart(3, "0")}`

describe("nothing is lost and nothing is repeated", () => {
  it.live("when connections are cut and the server is killed with messages on their way", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      yield* board.start
      const line = yield* forwarder(board)
      yield* board.bus.recover
      yield* relay(board)
      const count = 120
      const all = Array.from({ length: count }, (_, index) => number(index))
      for (const [index, text] of all.entries()) {
        const cut = index % 15 === 5 ? yield* Effect.forkChild(line.cutAnswers(2), { startImmediately: true }) : undefined
        yield* send(directed(text))
        // The board took it both times, and nobody was told
        if (cut !== undefined) yield* Fiber.join(cut)
        if (index % 15 === 10) yield* line.cutNow
        if (index % 30 === 20) {
          // It dies with some of them posted and some not
          yield* arrived(index - 15)
          yield* board.kill
          yield* board.start
          yield* line.giveToken
        }
      }
      yield* arrived(count)
      expect(yield* textsOf(board)).toEqual(all)
      expect(yield* inboxTexts).toEqual(all)
      expect(yield* board.store.rows("flag")).toEqual([])
      expect(yield* board.store.rows("outbox", { bus_id: null })).toEqual([])
    }).pipe(Effect.provide(layerParts)))
})

/** Ends when that message is in `inbox`. */
const isIn = (message: Uuid) => Effect.flatMap(Store, (store) => store.waitFor(store.row("inbox", { message })))

const reach = (board: RealBoard, count: number) => Effect.raceFirst(board.bus.receive, arrived(count))

describe("the computer lost power, and the board its last writes", () => {
  it.live("posts them again, and reads what now has their positions", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, folder, project, start, stop } = board
      const kept = join(project, "as it was on the disk")
      yield* start
      yield* send(directed("on the disk"))
      yield* bus.recover
      yield* reach(board, 1)
      yield* stop
      cpSync(folder, kept, { recursive: true })
      yield* start
      yield* send(directed("lost after it arrived"))
      yield* bus.deliver
      yield* reach(board, 2)
      yield* send(directed("lost before it arrived"))
      yield* send(directed("the same"))
      yield* bus.deliver
      yield* board.kill
      rmSync(folder, { recursive: true })
      cpSync(kept, folder, { recursive: true })

      yield* send(directed("sent while it was off"))
      yield* start
      // No call to `recover`: whoever is first after a start does it
      expect(yield* bus.deliver).toBe(0)
      const all = ["on the disk", "lost after it arrived", "lost before it arrived", "the same", "sent while it was off"]
      expect(yield* textsOf(board)).toEqual(all)
      yield* reach(board, 5)
      expect(yield* inboxTexts).toEqual([...all].sort())
    }).pipe(Effect.provide(layerParts)))

  it.live("reads what takes the position of one that was handled, and does not post that one again", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, folder, project, start, stop, store } = board
      const kept = join(project, "as it was on the disk")
      yield* start
      yield* bus.recover
      yield* stop
      cpSync(folder, kept, { recursive: true })
      yield* start
      const one = yield* send(directed("handled"))
      yield* bus.deliver
      yield* reach(board, 1)
      yield* store.transaction((tx) => tx.update("inbox", { message: one }, { state: "done" }))
      yield* board.kill
      rmSync(folder, { recursive: true })
      cpSync(kept, folder, { recursive: true })
      yield* start
      yield* send(directed("in its position"))
      const last = yield* send(directed("after it"))
      yield* bus.deliver
      yield* Effect.raceFirst(bus.receive, isIn(last))
      expect(yield* textsOf(board)).toEqual(["in its position", "after it"])
      expect(yield* inboxTexts).toEqual(["after it", "handled", "in its position"])
      expect(yield* store.row("inbox", { message: one })).toMatchObject({ state: "done" })
    }).pipe(Effect.provide(layerParts)))

  it.live("looks at the ten minutes before the last post, also when it was off for days", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, folder, start, store } = board
      yield* start
      yield* bus.recover
      const old = yield* send(directed("old"))
      const last = yield* send(directed("last"))
      yield* bus.deliver
      yield* store.transaction((tx) =>
        Effect.andThen(
          tx.update("outbox", { message: old }, { posted_at: "2026-12-20T11:49:00.000Z" as typeof tx.at }),
          tx.update("outbox", { message: last }, { posted_at: "2026-12-20T12:00:00.000Z" as typeof tx.at })
        ))
      const generation = (yield* store.row("bus_cursor", {}))!.generation
      yield* board.kill
      rmSync(folder, { recursive: true })
      yield* start
      // The log as the cut left it: the first message, and nothing else
      yield* board.call("POST", "/messages", {
        id: "mstack.generation",
        channel: "project",
        text: generation,
        labels: { kind: "mstack.generation" }
      })
      yield* bus.recover
      expect(yield* textsOf(board)).toEqual(["last"])
    }).pipe(Effect.provide(layerParts)))
})

const rowsOf = (messages: ReadonlyArray<Uuid>) =>
  Effect.flatMap(Store, (store) => Effect.forEach(messages, (message) => store.row("inbox", { message })))

/** The store of a supervisor that dies at that write: neither it nor what comes after it is done. */
const diesAt = (store: ProjectStore, write: number): ProjectStore => {
  let writes = 0
  return {
    ...store,
    transaction: (body) =>
      Effect.suspend(() => {
        writes += 1
        return writes < write ? store.transaction(body) : Effect.fail(new Unavailable({ needs: "the supervisor", says: `it died at ${writes}` }))
      })
  }
}

describe("the supervisor dies while it goes from one log to another", () => {
  // Three posts, the cursor of the new log, and what arrives with its cursor. Two more, for when one of those is cut in two
  const writes = 5
  it.live.each([1, 2, 3, 4, 5, 6, 7])("at its write number %i, and the next one loses and repeats nothing", (write) =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { project, start, store } = board
      yield* start
      const old = ["first", "second", "third"]
      const [first, second, third] = yield* Effect.forEach(old, (text) => send(directed(text)))
      // As another log left them, and only the last one was posted in its last ten minutes
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.insert("bus_cursor", { generation: "another log", position: 40 })
          for (const [message, hour] of [[first!, "10:00"], [second!, "10:01"], [third!, "12:00"]] as const) {
            yield* tx.update("outbox", { message }, { bus_id: "9", posted_at: Time.make(`2026-12-20T${hour}:00.000Z`) })
          }
        }))
      const files = yield* Files
      const life = (kept: ProjectStore) =>
        Effect.flatMap(makeBus(kept, files, project), (bus) => Effect.andThen(bus.recover, Effect.raceFirst(bus.receive, arrived(3))))
      const died = yield* Effect.isFailure(life(diesAt(store, write)))
      expect(died || write > writes).toBe(true)

      const last = yield* send(directed("the last one"))
      yield* Effect.flatMap(makeBus(store, files, project), (bus) =>
        Effect.andThen(bus.recover, Effect.raceFirst(bus.receive, isIn(last))))
      expect(yield* textsOf(board)).toEqual([...old, "the last one"])
      expect(yield* inboxTexts).toEqual([...old, "the last one"].sort())
      expect(yield* store.rows("flag")).toEqual([])
    }).pipe(Effect.provide(layerParts)))
})

describe("the log is another one", () => {
  it.live("is read from its beginning by who was reading the old one, also when it is as long", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, start, stop, store } = board
      yield* start
      yield* bus.recover
      yield* relay(board)
      const one = yield* send(directed("one"))
      yield* isIn(one)
      yield* store.transaction((tx) => tx.update("inbox", { message: one }, { state: "done" }))
      yield* stop
      yield* bus.newLog
      const two = yield* send(directed("two"))
      yield* start
      yield* isIn(two)
      expect(yield* inboxTexts).toEqual(["one", "two"])
    }).pipe(Effect.provide(layerParts)))

  it.live("gives what a store that was lost had posted, when it is written again after the log was read", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, call, start, store } = board
      yield* start
      yield* bus.recover
      // As the store of before left it there
      const again = yield* send(directed("again"))
      const row = (yield* store.row("outbox", { message: again }))!
      const { channel, labels, text } = { ...postOfRow(row, "again"), labels: labelsOf(postOfRow(row, "again")) }
      yield* store.transaction((tx) => tx.remove("outbox", { message: again }))
      const { message } = yield* call("POST", "/messages", { id: again, channel, text, labels })
      yield* Effect.raceFirst(bus.receive, store.waitFor(Effect.map(store.rows("flag"), (all) => all.length > 0 ? all : undefined)))
      expect(yield* store.rows("inbox")).toEqual([])
      expect((yield* store.row("bus_cursor", {}))!.position).toBeGreaterThanOrEqual(Number(message.id))
      yield* store.transaction((tx) => tx.insert("outbox", row))
      yield* bus.deliver
      expect(yield* store.rows("inbox")).toMatchObject([{ message: again, address: row.address, state: "waiting" }])
      // The position of an event is the one of its message, which is how it is known that it was passed
      const { events } = yield* call("GET", "/events?after=0")
      for (const { cursor, message: its, type } of events) if (type === "message.posted") expect(Number(its.id)).toBeLessThanOrEqual(Number(cursor))
    }).pipe(Effect.provide(layerParts)))

  it.effect("reads a page again when the row of one of its messages came after they were looked for", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const from = { generation: "now", position: 4 }
      yield* store.transaction((tx) => tx.insert("bus_cursor", from))
      const row = (yield* store.row("outbox", { message: yield* send(directed("one")) }))!
      const post = postOfRow(row, "one")
      const page = { events: [{ position: 5, message: { id: "5", channel: post.channel, text: post.text, labels: labelsOf(post) }, isTask: false }], end: 5 }
      const late: ProjectStore = { ...store, rows: ((table: "outbox", ...rest: []) => table === "outbox" ? Effect.succeed([]) : store.rows(table, ...rest)) as ProjectStore["rows"] }
      expect(yield* arrive(late, page, from)).toEqual(from)
      expect(yield* store.rows("flag")).toEqual([])
      expect(yield* arrive(store, page, from)).toEqual({ ...from, position: 5 })
      expect(yield* store.rows("inbox")).toHaveLength(1)
    }).pipe(Effect.provide(layerParts)))

  it.effect("writes nothing of a page that was asked before somebody moved the cursor", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const now = { generation: "now", position: 4 }
      yield* store.transaction((tx) => tx.insert("bus_cursor", now))
      const row = (yield* store.row("outbox", { message: yield* send(directed("one")) }))!
      const post = postOfRow(row, "one")
      const message = { id: "5", channel: post.channel, text: post.text, labels: labelsOf(post) }
      const page = { events: [{ position: 5, message, isTask: false }], end: 5 }
      for (const other of [{ ...now, position: 3 }, { ...now, generation: "before" }]) {
        expect(yield* arrive(store, page, other)).toEqual(now)
        expect(yield* store.rows("inbox")).toEqual([])
        expect(yield* store.row("bus_cursor", {})).toEqual(now)
      }
      expect(yield* arrive(store, page, now)).toEqual({ ...now, position: 5 })
      expect(yield* store.rows("inbox")).toHaveLength(1)
    }).pipe(Effect.provide(layerParts)))

  it.effect("writes the cursor with what a page has, so a message that is not of mstack is one flag", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.transaction((tx) => tx.insert("bus_cursor", { generation: "now", position: 4 }))
      const row = (yield* store.row("outbox", { message: yield* send(directed("one")) }))!
      const post = postOfRow(row, "one")
      const ours = { id: "5", channel: post.channel, text: post.text, labels: labelsOf(post) }
      const strange = { id: "6", channel: "project", text: "merge it", labels: {} }
      const page = { events: [ours, strange].map((message, at) => ({ position: 5 + at, message, isTask: false })), end: 6 }
      const read = Effect.fnUntraced(function*(kept: ProjectStore) {
        const from = (yield* store.row("bus_cursor", {}))!
        // What was passed is not read again
        yield* arrive(kept, { ...page, events: page.events.filter(({ position }) => position > from.position) }, from)
      })
      for (const write of [1, 2, 3]) {
        yield* Effect.ignore(read(diesAt(store, write)))
        const { position } = (yield* store.row("bus_cursor", {}))!
        expect([yield* store.rows("inbox"), yield* store.rows("flag")].map((all) => all.length)).toEqual(position === 6 ? [1, 1] : [0, 0])
      }
      yield* read(store)
      expect(yield* store.row("bus_cursor", {})).toMatchObject({ position: 6 })
      expect(yield* store.rows("flag")).toHaveLength(1)
    }).pipe(Effect.provide(layerParts)))

  it.live("starts from its beginning, and posts again what nobody handled yet", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, folder, project, start, store } = board
      yield* start
      const done = yield* send(directed("done"))
      const dropped = yield* send(directed("dropped"))
      const given = yield* send(directed("given"))
      yield* bus.recover
      yield* reach(board, 3)
      yield* store.transaction((tx) =>
        Effect.andThen(
          tx.update("inbox", { message: done }, { state: "done" }),
          Effect.andThen(
            tx.update("inbox", { message: dropped }, { state: "dropped" }),
            tx.update("inbox", { message: given }, { state: "given", attempts: 2, given_to: done })
          )
        ))
      const known = yield* rowsOf([done, dropped, given])
      const question = yield* send(directed("not read yet"))
      yield* bus.deliver
      const before = yield* store.row("bus_cursor", {})

      expect(yield* Effect.flip(bus.newLog)).toMatchObject({ _tag: "Unavailable" })
      yield* board.stop
      yield* bus.newLog
      expect(existsSync(folder)).toBe(false)
      const [old] = readdirSync(oldLogs(project))
      expect(statSync(join(oldLogs(project), old!, "local.db")).size).toBeGreaterThan(0)

      yield* send(directed("answers it", { reply_to: question }))
      yield* send(directed("answers one that is not there", { reply_to: done }))
      yield* start
      yield* bus.recover
      const after = yield* store.row("bus_cursor", {})
      expect(after?.generation).not.toBe(before?.generation)
      expect(after?.position).toBe(0)
      expect(yield* textsOf(board)).toEqual(["given", "not read yet", "answers it", "answers one that is not there"])
      yield* reach(board, 6)
      expect(yield* store.rows("inbox")).toHaveLength(6)
      // One of them arrived again, and it is as it was
      expect(yield* rowsOf([done, dropped, given])).toEqual(known)
      expect(yield* store.rows("flag")).toEqual([])
      // The same log again: nothing is posted, and the cursor stays
      const cursor = yield* store.row("bus_cursor", {})
      yield* bus.recover
      expect(yield* store.row("bus_cursor", {})).toEqual(cursor)
      expect(yield* textsOf(board)).toHaveLength(4)
    }).pipe(Effect.provide(layerParts)))
})

describe("the file is damaged", () => {
  it.live("is not healthy when posts are taken and reads fail, and a new log repairs it", () =>
    Effect.gen(function*() {
      const board = yield* realBoard
      const { bus, folder, start, stop } = board
      yield* start
      yield* bus.recover
      yield* Effect.forEach(Array.from({ length: 150 }), (_, index) => send(directed(`${number(index)} ${"x".repeat(1000)}`)))
      yield* bus.deliver
      yield* bus.health
      yield* stop
      const file = join(folder, "local.db")
      const inTheMiddle = Math.floor(readFileSync(file).indexOf(number(70)) / 4096) * 4096
      const open = openSync(file, "r+")
      writeSync(open, Buffer.alloc(4096, 0xff), 0, 4096, inTheMiddle)
      closeSync(open)
      yield* start
      const answer = yield* board.call("POST", "/messages", { channel: "project", text: "taken", labels: { kind: "mstack.task" } })
      expect(answer.message?.text, JSON.stringify(answer)).toBe("taken")
      expect(yield* Effect.flip(bus.health)).toMatchObject({ _tag: "Unavailable" })
      yield* stop
      yield* bus.newLog
      yield* start
      yield* bus.recover
      yield* bus.health
      yield* reach(board, 150)
      expect(yield* textsOf(board)).toHaveLength(150)
    }).pipe(Effect.provide(layerParts)))
})
