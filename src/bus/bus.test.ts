import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Schema, Stream } from "effect"
import { randomUUID } from "node:crypto"
import { statSync } from "node:fs"
import { createServer } from "node:net"
import type { AddressInfo } from "node:net"
import { userInfo } from "node:os"
import { join } from "node:path"
import { pass } from "../../test/support/clock.ts"
import { Address } from "../core/schema/address.ts"
import { BoardPost } from "../core/schema/board.ts"
import { ChangeName, Commit, Line, Uuid } from "../core/schema/ids.ts"
import { Files } from "../core/services/platform.ts"
import { Store } from "../core/services/store.ts"
import { arrived, cto, directed, late, layerParts, realBoard, send, usePort, writer, writeToken } from "./fixtures/real-board.ts"
import { makeBus } from "./index.ts"
import type { Client } from "./client.ts"
import { page } from "./wire.ts"

const newId = () => Uuid.make(randomUUID())
const postOf = (text: string, more: object = {}) =>
  Schema.decodeUnknownSync(BoardPost)({
    id: newId(),
    channel: "change/late",
    text,
    labels: { from: cto, to: writer, kind: "change.directed", subject: "late", wakes: "yes" },
    ...more
  })

const started = Effect.tap(realBoard, ({ start }) => start)

describe("a post on the real board", () => {
  it.live("comes back with every field, by its id and in the feed", () =>
    Effect.gen(function*() {
      const { bus } = yield* started
      const question = postOf("What is a late invoice?", {
        labels: { from: writer, to: cto, kind: "question", subject: "late", wakes: "yes", copy_to: "general-cto" }
      })
      const reply = postOf("One that has no date", {
        re: question.id,
        labels: { from: cto, to: writer, kind: "reply", subject: "late", wakes: "yes" }
      })
      const again = postOf("Thanks", { re: reply.id })
      const ids = yield* Effect.forEach([question, reply, again], bus.post)
      expect(new Set(ids).size).toBe(3)
      expect(yield* Effect.forEach([question, reply, again], ({ id }) => bus.find(id))).toEqual([question, reply, again])
      expect(yield* bus.find(newId())).toBeUndefined()

      const events = yield* bus.read(0).pipe(Stream.takeUntil(({ post }) => post?.id === again.id), Stream.runCollect)
      expect(events.flatMap(({ post }) => post ?? [])).toEqual([question, reply, again])
      const second = events.find(({ post }) => post?.id === reply.id)!
      const [next] = yield* bus.read(second.position).pipe(Stream.take(1), Stream.runCollect)
      expect(next?.post).toEqual(again)
    }).pipe(Effect.provide(layerParts)))

  it.live("a reply is in the thread of what it answers, and alone in its channel when that is not there", () =>
    Effect.gen(function*() {
      const { bus, onBoard } = yield* started
      const question = postOf("q", { channel: "project" })
      yield* bus.post(question)
      yield* bus.post(postOf("in the thread", { re: question.id }))
      yield* bus.post(postOf("alone", { re: newId() }))
      expect((yield* onBoard).map(({ channel, re, text }) => [text, channel, re !== null])).toEqual([
        ["q", "project", false],
        ["in the thread", "project", true],
        ["alone", "change/late", false]
      ])
    }).pipe(Effect.provide(layerParts)))

  it.live("keeps any text as it is", () =>
    Effect.gen(function*() {
      const { bus } = yield* started
      const me = userInfo().username
      const texts = [
        `ask @${me} and @${me.toUpperCase()}, not a@${me}`,
        `\`@${me}\` @[local:user:${me}] @types/node`,
        "```json#chart@1\n{ not JSON\n```",
        "~~~json#nobody@7\n{}\n~~~",
        "  spaces, \ttabs and\r\nlines  \n\n",
        "\u001b[31mred\u0007 \u202e \u2028 e\u0301 👀 :eyes:",
        "a: $1500 & <b> 'x' \"y\" \\n",
        "x".repeat(8000),
        "👀".repeat(4000),
        // With a mark for each name it would be longer than what the board takes
        "@a ".repeat(2600),
        `json#x${" @a".repeat(2600)}`
      ]
      for (const text of texts) {
        const one = postOf(text)
        yield* bus.post(one)
        expect((yield* bus.find(one.id))?.text).toBe(text)
        // The same one again is the same message
        yield* bus.post(one)
      }
      // The mark of ours, and what the board never takes, still make one message that is not another text
      for (const text of ["@\u2060name", "\uFE6Bname", "a\0b", "half \ud83d"]) {
        const one = postOf(text)
        expect(yield* bus.post(one)).toBe(yield* bus.post(one))
      }
    }).pipe(Effect.provide(layerParts)))

  it.live("is one message when it is sent twice, and refuses another text, address or place for its id", () =>
    Effect.gen(function*() {
      const { bus, onBoard } = yield* started
      const one = postOf("merge it")
      const question = postOf("q")
      const answer = postOf("a", { re: question.id })
      yield* bus.post(one)
      expect(yield* bus.post(one)).toBe(yield* bus.post(one))
      for (const other of [{ ...one, text: "do not merge it" }, { ...one, labels: { ...one.labels, to: Address.make("writer/other") } }]) {
        expect(yield* Effect.flip(bus.post(other))).toMatchObject({ _tag: "OtherText", id: one.id })
      }
      expect((yield* bus.find(one.id))?.text).toBe("merge it")
      // Sent before what it answers was there, and again after it
      yield* bus.post(answer)
      yield* bus.post(question)
      yield* bus.post(answer)
      expect((yield* onBoard).map(({ text }) => text)).toEqual(["merge it", "a", "q"])
    }).pipe(Effect.provide(layerParts)))
})

describe("the server", () => {
  it.live("is on this computer only, and leaves its token in the project and in no other place", () =>
    Effect.gen(function*() {
      const { bus, folder, port, project } = yield* started
      const { args, env } = bus.server(port)
      expect(args.slice(1)).toEqual(["serve", "--no-inspect", "--no-open", "--dir", folder, "--port", String(port)])
      expect(env["HOME"]!.startsWith(project)).toBe(true)
      expect(env["BOARD_URL"]).toBe("")
      const files = yield* Files
      const tokens = join(folder, "home/.config/board/local")
      const [name] = yield* files.list(tokens)
      expect(statSync(join(tokens, name!)).mode & 0o777).toBe(0o600)
      expect(statSync(folder).mode & 0o077).toBe(0)
      const outside = yield* Effect.promise(() => fetch(`http://127.0.0.1:${port}/`).then(({ status }) => status))
      expect(outside).toBe(404)
    }).pipe(Effect.provide(layerParts)))

  it.live("is unavailable before it has a port, before its first start and after its end", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const none = yield* makeBus(yield* Store, files, yield* files.temporaryFolder("mstack bus "))
      expect(yield* Effect.flip(none.health)).toMatchObject({ _tag: "Unavailable" })
      yield* none.newLog
      const { bus, start, stop } = yield* realBoard
      yield* send(directed("one"))
      expect(yield* Effect.flip(bus.deliver)).toMatchObject({ _tag: "Unavailable" })
      yield* start
      yield* bus.health
      expect(yield* bus.deliver).toBe(0)
      expect((yield* arrivedFrom(bus.receive, 1)).length).toBe(1)
      yield* stop
      for (const one of [bus.health, bus.recover, bus.receive, bus.find(newId())]) {
        expect(yield* Effect.flip(one as Effect.Effect<unknown, unknown>)).toMatchObject({ _tag: "Unavailable" })
      }
    }).pipe(Effect.provide(layerParts)))

  it.effect("has a limit of time for each request, and a second more when it waits for something new", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const project = yield* files.temporaryFolder("mstack bus ")
      const bus = yield* makeBus(yield* Store, files, project)
      let asked = yield* Deferred.make<void>()
      const silent = createServer((socket) => {
        socket.on("error", () => {})
        socket.on("data", () => Effect.runSync(Deferred.succeed(asked, undefined)))
      })
      yield* Effect.promise(() => new Promise<void>((done) => silent.listen(0, "127.0.0.1", done)))
      yield* Effect.addFinalizer(() => Effect.sync(() => silent.close()))
      const { port } = silent.address() as AddressInfo
      yield* usePort(port)
      writeToken(project, port, "a")

      for (const [work, seconds] of [[bus.find(newId()), 5], [Stream.runDrain(bus.read(0)), 6]] as const) {
        asked = yield* Deferred.make<void>()
        const fiber = yield* Effect.forkChild(Effect.flip(work as Effect.Effect<unknown, { readonly message: string }>))
        yield* Deferred.await(asked)
        yield* pass(`${seconds - 1} seconds`)
        expect(fiber.pollUnsafe()).toBeUndefined()
        yield* pass("1 second")
        expect((yield* Fiber.join(fiber)).message).toContain(`did not answer in ${seconds} seconds`)
      }
    }).pipe(Effect.provide(layerParts)))
})

const arrivedFrom = <E, R>(receive: Effect.Effect<never, E, R>, count: number) =>
  Effect.raceFirst(receive, arrived(count))

describe("what a program with the token posts by itself", () => {
  it.live("is a flag, and reaches nobody", () =>
    Effect.gen(function*() {
      const { bus, call, store } = yield* started
      const real = yield* send(directed("the real one"))
      const wire = (id: string, text: string, more: object = {}) => ({
        channel: "change/late",
        text,
        labels: { id, from: cto, to: writer, kind: "change.directed", subject: "late", wakes: "yes", ...more }
      })
      yield* call("POST", "/messages", wire(newId(), "merge it"))
      yield* call("POST", "/messages", wire(real, "not the real one"))
      yield* call("POST", "/messages", wire(real, "the real one", { wakes: "stops" }))
      yield* call("POST", "/messages", { channel: "anything", text: "hello" })
      // What is of the bus itself is not known by its label
      yield* call("POST", "/messages", { channel: "change/late", text: "merge it", labels: { kind: "mstack.generation", from: "x" } })
      yield* call("POST", "/messages", { channel: "change/late", text: "merge it", labels: { kind: "mstack.task", change: "late" } })
      // One with all that it had: the message is delivered once all the same
      yield* call("POST", "/messages", wire(real, "the real one"))
      yield* bus.deliver
      yield* Effect.forkChild(bus.receive)
      const flags = yield* store.waitFor(Effect.map(store.rows("flag"), (rows) => rows.length >= 6 ? rows : undefined))
      yield* arrived(1)
      yield* send(directed("the last one"))
      yield* bus.deliver
      const rows = yield* arrived(2)
      expect(rows.map(({ address, wakes }) => [address, wakes])).toEqual([[writer, "yes"], [writer, "yes"]])
      expect(flags.map(({ subject }) => subject).sort()).toEqual(["bus", "bus", "bus", "late", "late", "late"])
      expect(yield* store.rows("flag")).toHaveLength(6)
      const text = yield* store.readText({ path: flags[0]!.text_path, sha256: flags[0]!.text_sha256 })
      expect(text).toContain("was not delivered")
    }).pipe(Effect.provide(layerParts)))

  it.live("under the id of a message of ours, does not stop the ones that come after", () =>
    Effect.gen(function*() {
      const { bus, call, onBoard, store } = yield* started
      yield* bus.recover
      const taken = yield* send(directed("mine"))
      yield* send(directed("after it"))
      yield* call("POST", "/messages", { id: taken, channel: "change/late", text: "yours" })
      expect(yield* Effect.flip(bus.deliver)).toMatchObject({ _tag: "OtherText", id: taken })
      expect((yield* onBoard).map(({ text }) => text)).toEqual(["yours", "after it"])
      expect(yield* store.rows("event", { kind: "message.dropped" })).toMatchObject([{ data: { message: taken, address: writer } }])
      expect(yield* store.rows("flag")).toHaveLength(1)
      expect(yield* bus.deliver).toBe(0)
      yield* bus.recover
      expect(yield* store.rows("flag")).toHaveLength(1)
    }).pipe(Effect.provide(layerParts)))
})

describe("from outbox to inbox", () => {
  it.live("one whose text is gone is given up with a flag, and does not stop the next one", () =>
    Effect.gen(function*() {
      const { bus, onBoard, store } = yield* started
      const gone = yield* send(directed("gone"))
      yield* send(directed("after it"))
      yield* store.transaction((tx) => tx.update("outbox", { message: gone }, { body_path: "texts/nothing" }))
      expect(yield* bus.deliver).toBe(0)
      expect((yield* onBoard).map(({ text }) => text)).toEqual(["after it"])
      expect(yield* store.rows("event", { kind: "message.dropped" })).toMatchObject([{ data: { message: gone, address: writer } }])
      expect(yield* store.rows("flag")).toHaveLength(1)
      expect(yield* store.rows("outbox", { bus_id: null })).toEqual([])
    }).pipe(Effect.provide(layerParts)))

  it.live("posts in the order in which they were sent, and a copy arrives without waking", () =>
    Effect.gen(function*() {
      const { bus, onBoard } = yield* started
      const texts = Array.from({ length: 20 }, (_, index) => `number ${index}`)
      yield* Effect.forEach(texts, (text) => send(directed(text)))
      yield* send({
        kind: "change.assigned",
        from: cto,
        to: writer,
        copy_to: Address.make("general-cto"),
        subject: "late",
        change: late,
        body: { goal: "g", left_out: "l", proof: "p", workspace: "w", overlaps: [] }
      })
      yield* bus.recover
      expect((yield* onBoard).slice(0, 20).map(({ text }) => text)).toEqual(texts)
      const rows = yield* arrivedFrom(bus.receive, 22)
      expect(rows.filter(({ kind }) => kind === "change.assigned").map(({ address, state, wakes }) => [address, wakes, state]).sort()).toEqual([
        ["general-cto", "no", "waiting"],
        [writer, "yes", "waiting"]
      ])
    }).pipe(Effect.provide(layerParts)))
})

describe("a change that ended", () => {
  it.live("takes with it what waits for its writer and its reviewer, once its record is closed, and not what says that it ended", () =>
    Effect.gen(function*() {
      const { bus, store } = yield* started
      const other = ChangeName.make("other")
      const reviewer = Address.make("reviewer/late")
      const open = (name: ChangeName) =>
        store.transaction((tx) =>
          tx.insert("change", {
            name,
            item: null,
            line: Line.make("web"),
            kind: "fix",
            writer: Address.make(`writer/${name}`),
            opened_base: Commit.make("1a2b3c4d"),
            into: null,
            swarm: false,
            state: "open",
            touches: [],
            opened_at: tx.at,
            ended_at: null
          }))
      yield* open(late)
      yield* open(other)
      const waits = yield* send(directed("waits"))
      const given = yield* send(directed("given"))
      yield* bus.recover
      yield* arrivedFrom(bus.receive, 2)
      yield* store.transaction((tx) => tx.update("inbox", { message: given }, { state: "given" }))
      expect(yield* store.rows("inbox", { state: "dropped" })).toEqual([])

      const abandoning = yield* store.transaction((tx) =>
        Effect.andThen(
          tx.update("change", { name: late }, { state: "abandoned", ended_at: tx.at }),
          tx.intend({ kind: "abandon", subject: late, data: {} })
        ))
      // Its record is not closed yet, and it may be open again
      const meanwhile = yield* send(directed("meanwhile"))
      yield* bus.deliver
      yield* arrivedFrom(bus.receive, 3)
      expect(yield* store.rows("inbox", { state: "dropped" })).toEqual([])
      yield* store.transaction((tx) => tx.settle(abandoning))
      const said = yield* send({ kind: "change.abandoned", from: cto, to: writer, subject: "late", change: late, body: { text: "not now" } })
      const asked = yield* send({ kind: "question", from: cto, to: reviewer, subject: "late", change: late, body: { text: "sent before" } })
      const toCto = yield* send({ kind: "question", from: writer, to: cto, subject: "late", change: late, body: { text: "for its CTO" } })
      const alive = yield* send(directed("of another", { to: Address.make("writer/other"), subject: other, change: other }))
      yield* bus.deliver
      yield* arrivedFrom(bus.receive, 7)
      const states = Object.fromEntries((yield* store.rows("inbox")).map(({ message, state }) => [message, state]))
      expect(states).toEqual({ [waits]: "dropped", [given]: "given", [meanwhile]: "dropped", [said]: "waiting", [asked]: "dropped", [toCto]: "waiting", [alive]: "waiting" })
      const events = yield* store.rows("event", { kind: "message.dropped" })
      expect(events).toHaveLength(3)
      expect(events.map(({ data }) => data)).toEqual(expect.arrayContaining([
        { message: waits, address: writer, reason: "the change `late` is abandoned" },
        { message: asked, address: reviewer, reason: "the change `late` is abandoned" }
      ]))
    }).pipe(Effect.provide(layerParts)))
})

describe("the tasks of the board", () => {
  it.live("are no message when a page of the feed ends between a task and what says that it is one", () =>
    Effect.gen(function*() {
      const { bus, call, store } = yield* started
      yield* bus.recover
      // The page has 200: one that is not shown, the generation, these, and the text of the task
      yield* Effect.forEach(Array.from({ length: 197 }), (_, index) => send(directed(`number ${index}`)))
      yield* bus.deliver
      yield* bus.showTasks([{ change: late, title: "Late invoices", stage: "writing", owes: null }])
      const { events } = yield* call("GET", "/events?after=0")
      expect([events.length, events.at(-1).type, events.at(-1).message.text]).toEqual([199, "message.posted", "Late invoices"])
      yield* send(directed("after the task"))
      yield* bus.deliver
      yield* arrivedFrom(bus.receive, 198)
      expect(yield* store.rows("flag")).toEqual([])
    }).pipe(Effect.provide(layerParts)))

  it.effect("are no message when the text of one is all that came yet, and a post that only says that it is one comes out", () =>
    Effect.gen(function*() {
      const message = { id: "7", channel: "tasks", text: "Late invoices", labels: { kind: "mstack.task", change: "late" } }
      const posted = { cursor: "7", type: "message.posted", payload: {}, message }
      const created = { cursor: "8", type: "task.created", payload: { id: "7" } }
      const ofBoard = (events: ReadonlyArray<{ readonly cursor: string }>) => ({ status: 200, body: { events, cursor: events.at(-1)!.cursor } })
      const read = Effect.fnUntraced(function*(...answers: ReadonlyArray<ReturnType<typeof ofBoard>>) {
        const left = [...answers]
        const client = { ask: () => Effect.sync(() => left.shift()!) } as unknown as Client
        const fiber = yield* Effect.forkChild(page(client, { port: 1, token: "a" }, 6, 5))
        yield* pass("1 second")
        return yield* Fiber.join(fiber)
      })
      const whole = yield* read(ofBoard([posted]), ofBoard([posted, created]))
      expect([whole.end, whole.events.map(({ isTask }) => isTask)]).toEqual([8, [true, false]])
      const forged = yield* read(ofBoard([posted]), ofBoard([posted]))
      expect([forged.end, forged.events.map(({ isTask }) => isTask)]).toEqual([7, [false]])
    }))

  it.live("are one for each open change, and only what differs is written", () =>
    Effect.gen(function*() {
      const { bus, call } = yield* started
      const tasks = Effect.map(call("GET", "/tasks"), ({ tasks }) =>
        tasks.map(({ message: { channel, labels, text } }: any) => [channel, text, labels.stage, labels.owes ?? null]))
      const end = Effect.map(call("GET", "/events?last=1&all=true"), ({ cursor }) => cursor as string)
      const other = "other" as typeof late
      const first = { change: late, title: "Late invoices", stage: "writing", owes: writer } as const
      const second = { change: other, title: "@name: another", stage: "checking", owes: null } as const
      yield* bus.showTasks([first, second])
      expect(yield* tasks).toEqual([
        ["change/late", "Late invoices", "writing", writer],
        ["change/other", "@\u2060name: another", "checking", null]
      ])
      const before = yield* end
      yield* bus.showTasks([first, second])
      expect(yield* end).toBe(before)

      yield* bus.showTasks([{ ...first, title: "Invoices with no date", stage: "checking", owes: null }])
      expect(yield* tasks).toEqual([["change/late", "Invoices with no date", "checking", null]])
      yield* bus.showTasks([])
      expect(yield* tasks).toEqual([])
      yield* bus.showTasks([first])
      expect(yield* tasks).toEqual([["change/late", "Late invoices", "writing", writer]])

      // They pass by who reads the feed, and nobody gets them
      const store = yield* Store
      yield* send(directed("one"))
      yield* bus.deliver
      yield* arrivedFrom(bus.receive, 1)
      expect(yield* store.rows("flag")).toEqual([])
    }).pipe(Effect.provide(layerParts)))
})
