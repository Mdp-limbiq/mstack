import { afterEach, beforeEach, describe, expect, it } from "@effect/vitest"
import { Clock, Effect, Fiber, Layer, Queue, Stream } from "effect"
import { existsSync, readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Place } from "../core/program/place.ts"
import { version } from "../core/program/version.ts"
import { Unavailable } from "../core/schema/errors.ts"
import { ProjectName, Text, Time, Uuid } from "../core/schema/ids.ts"
import { Files, Locks, Processes } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { layer as realFiles } from "../platform/files.ts"
import { layerLocks } from "../platform/sqlite.ts"
import { pass, setClock } from "../../test/support/clock.ts"
import { layerMachineStore } from "../../test/support/store.ts"
import type { Ask } from "./ask.ts"
import { asks } from "./fixtures/asked.ts"
import { makeOwner } from "./fixtures/folder.ts"
import type { Owner } from "./fixtures/folder.ts"
import { hookAnswered, printedIn } from "./chat-file.ts"
import { checkRelease } from "../remote/release.ts"
import { told } from "./fixtures/told.ts"
import { answerHook } from "./hook.ts"
import { wakeLine } from "./lines.ts"
import { refusedFolder, refusedItems } from "./refused.ts"
import { runNotifier } from "./run.ts"
import { waitForWake } from "./wait.ts"
import { notTaken, readInbox, take } from "./wakes.ts"

const facturas = ProjectName.make("facturas")
const at = Time.make("2026-12-23T12:00:00.000Z")
const signal = (seq: number, wakes = true) => ({ seq, mark: `decision/d${seq}@${"0".repeat(16)}`, kind: "decision", wakes })

let owner: Owner
let others: ReturnType<typeof asks>
/** What `codex` was called with, and how it ends. */
let codex: { calls: Array<ReadonlyArray<string>>; code: number; ends: boolean }
/** The inbox of each project that is being followed, that a test writes in. */
let inboxes: Map<string, Queue.Queue<unknown>>
/** What the inbox has when somebody reads it. */
let waits: Stream.Stream<unknown, Unavailable>

beforeEach(() => {
  owner = makeOwner()
  others = asks()
  codex = { calls: [], code: 0, ends: true }
  inboxes = new Map()
  waits = Stream.empty
  disk = { asking: 0, turns: 0 }
  others.answers["board"] = () => Stream.make({ path: "/board.html" })
  others.answers["inbox"] = ({ follow }, project) =>
    follow !== true ? waits : Stream.unwrap(Effect.map(Queue.unbounded<unknown>(), (queue) => {
      inboxes.set(project!.name, queue)
      return Stream.concat(Stream.make({ version }), Stream.fromQueue(queue))
    }))
})
afterEach(() => owner.remove())

const processes = Layer.succeed(Processes, {
  run: (program: string, args: ReadonlyArray<string>) =>
    Effect.suspend(() => {
      codex.calls.push([program, ...args])
      return codex.ends ? Effect.succeed({ exitCode: codex.code, stdout: "", stderr: codex.code === 0 ? "" : "no such thread" }) : Effect.never
    })
} as unknown as Processes["Service"])

/**
 * `asking`: how many answers of it are on their way. `turns`: how many times the program goes around before each one. In a
 * computer with much work they are many.
 */
let disk: { asking: number; turns: number }
const turnOfLoop = () => new Promise<void>((done) => setImmediate(done))
const files = Layer.effect(Files, Effect.map(Files, (real) => {
  const slow = (work: Effect.Effect<unknown>) =>
    Effect.suspend(() => {
      disk.asking += 1
      const turns = Effect.promise(async () => {
        for (let turn = 0; turn < disk.turns; turn++) await turnOfLoop()
      })
      return Effect.ensuring(Effect.andThen(turns, work), Effect.sync(() => void (disk.asking -= 1)))
    })
  const all = Object.entries(real) as unknown as ReadonlyArray<readonly [string, (...given: ReadonlyArray<unknown>) => Effect.Effect<unknown>]>
  return Object.fromEntries(all.map(([name, work]) => [name, (...given: ReadonlyArray<unknown>) => slow(work(...given))])) as unknown as Files["Service"]
})).pipe(Layer.provide(realFiles))

const test = (name: string, body: () => Effect.Effect<void, unknown, MachineStore | Files | Locks | Ask | Place | Processes>) =>
  it.effect(name, () =>
    Effect.andThen(setClock(), body()).pipe(Effect.provide(Layer.mergeAll(
      layerMachineStore,
      files,
      layerLocks,
      processes,
      Layer.suspend(() => others.layer),
      Layer.sync(Place, () => owner.place(owner.root))
    ))))

/** The clock of a test does not wait for the disk, so whoever moves it does. */
const diskAnswered = Effect.promise(async () => {
  do await turnOfLoop()
  while (disk.asking > 0)
})
const aSecond = Effect.andThen(pass("1 second"), diskAnswered)
/** Moves the clock second by second until it is so. */
const until = (isSo: () => boolean) =>
  Effect.gen(function*() {
    yield* diskAnswered
    while (!isSo()) yield* aSecond
  })
const start = Effect.forkChild(runNotifier, { startImmediately: true })
/** The first time that `table` is written with that, the store does not take it. */
const failsOnce = <A, E, R>(how: "insert" | "put", table: string, work: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    const machine = yield* MachineStore
    let failed = false
    const transaction: typeof machine.transaction = (body) =>
      machine.transaction((tx) =>
        body({
          ...tx,
          [how]: (name: never, row: never) => {
            if (failed || name !== table) return tx[how](name, row)
            failed = true
            return Effect.fail(new Unavailable({ needs: "the store", says: "the disk is full" }))
          }
        }))
    return yield* Effect.provideService(work, MachineStore, { ...machine, transaction })
  })
const following = (name: string) => until(() => inboxes.has(name))
const arrives = (name: string, ...lines: ReadonlyArray<unknown>) => Queue.offerAll(inboxes.get(name)!, lines)
/** Everything that was due in a minute was done, so what did not happen will not. */
const aWhile = Effect.gen(function*() {
  yield* diskAnswered
  for (let step = 0; step < 60; step++) yield* aSecond
})
/** How the wait of that chat ends. The clock moves on: what wakes it may not be written yet. */
const woken = (chat: string, projects: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const waiting = yield* Effect.forkChild(waitForWake(chat, Effect.succeed(projects)), { startImmediately: true })
    yield* until(() => waiting.pollUnsafe() !== undefined)
    return yield* Fiber.join(waiting)
  })
const asked = (name: string, project = "facturas") => others.asked.filter((one) => one.name === name && one.project === project)

describe("the notifier, for a chat of Claude Code", () => {
  test("ends the wait of the registered chat, and starts nothing", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" })
      yield* start
      const waiting = yield* Effect.forkChild(waitForWake("chat-1", Effect.succeed(["facturas"])))
      yield* following("facturas")
      yield* arrives("facturas", signal(3, false))
      yield* aWhile
      expect(waiting.pollUnsafe()).toBeUndefined()
      yield* arrives("facturas", signal(4))
      expect(yield* Fiber.join(waiting)).toBe("needed")
      expect(codex.calls).toEqual([])
    }))

  test("does not wake it for what it read before the notifier saw it", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      const caller = { _tag: "Controller", tool: "claude", chat: "chat-1" } as const
      const inChat = Effect.provideService(Place, owner.place(folder))
      const itemOf = (seq: number) => ({ project: "facturas", mark: signal(seq).mark })
      yield* inChat(printedIn(caller, [itemOf(3)]))
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(3))
      yield* aWhile
      expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])

      // It comes while the inbox that has it is being read
      const reading = yield* Queue.unbounded<"go on">()
      const read = yield* Effect.forkChild(
        inChat(readInbox(caller, ["facturas"], Effect.as(Queue.take(reading), { items: [itemOf(4)], unread: [] }))),
        { startImmediately: true }
      )
      yield* diskAnswered
      yield* arrives("facturas", signal(4), signal(5))
      yield* aSecond
      expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])
      yield* Queue.offer(reading, "go on")
      yield* Fiber.join(read)
      yield* aWhile
      expect((yield* notTaken("chat-1", ["facturas"])).map(({ event_seq }) => event_seq)).toEqual([5])

      // It does not have it any more when its conversation was compacted
      yield* take(yield* notTaken("chat-1", ["facturas"]))
      yield* inChat(printedIn(caller, [itemOf(6)]))
      yield* inChat(hookAnswered("claude", "chat-1", "start", true))
      yield* arrives("facturas", signal(6))
      yield* aWhile
      expect((yield* notTaken("chat-1", ["facturas"])).map(({ event_seq }) => event_seq)).toEqual([6])
    }))

  test("wakes it again for the same thing, with the same words, that came back", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      const caller = { _tag: "Controller", tool: "claude", chat: "chat-1" } as const
      const { mark } = signal(3)
      const finishedAt = (hour: number) => ({ project: "facturas", mark, class: "request-done", text: "Listo.", since: `2026-12-23T${hour}:00:00.000Z`, next: "" })
      const reads = readInbox(caller, ["facturas"], Effect.succeed({ items: [finishedAt(10)], unread: [] })).pipe(
        Effect.provideService(Place, owner.place(folder))
      )
      const wakesFor = (seq: number) =>
        Effect.gen(function*() {
          yield* arrives("facturas", { ...signal(3), seq })
          yield* aWhile
          const rows = yield* notTaken("chat-1", ["facturas"])
          yield* take(rows)
          return rows.length
        })
      yield* start
      yield* following("facturas")
      waits = Stream.make(finishedAt(10))
      expect(yield* wakesFor(3)).toBe(1)
      yield* reads
      // It read this one
      expect(yield* wakesFor(4)).toBe(0)
      waits = Stream.make(finishedAt(11))
      expect(yield* wakesFor(5)).toBe(1)
      // It was closed before this came
      waits = Stream.empty
      expect(yield* wakesFor(6)).toBe(0)
      waits = Stream.fail(new Unavailable({ needs: "server", says: "no connection" }))
      expect(yield* wakesFor(7)).toBe(1)
      waits = Stream.never
      expect(yield* wakesFor(8)).toBe(1)
    }))

  test("does not wake it for what its hook is printing when the owner writes", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      const reading = yield* Queue.unbounded<"go on">()
      others.answers["progress"] = () => Stream.empty
      yield* start
      yield* following("facturas")
      waits = Stream.fromEffect(Effect.as(Queue.take(reading), { project: "facturas", mark: signal(4).mark, class: "decision", text: "¿Cuál?", since: at, next: "mstack answer" }))
      const hook = yield* Effect.forkChild(
        answerHook("prompt", "claude", JSON.stringify(told.claude.prompt("chat-1"))).pipe(Effect.provideService(Place, owner.place(folder))),
        { startImmediately: true }
      )
      yield* until(() => asked("inbox").length > 1)
      yield* arrives("facturas", signal(4), signal(5))
      yield* aSecond
      yield* Queue.offer(reading, "go on")
      expect(yield* Fiber.join(hook)).toContain("¿Cuál?")
      waits = Stream.empty
      yield* aWhile
      expect((yield* notTaken("chat-1", ["facturas"])).map(({ event_seq }) => event_seq)).toEqual([5])
    }))

  test("starts from what the chat was told, and not from the beginning", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" })
      const first = yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(4))
      yield* (yield* MachineStore).waitFor(Effect.map(notTaken("chat-1", ["facturas"]), ([row]) => row))
      yield* Fiber.interrupt(first)
      inboxes.clear()
      yield* start
      yield* following("facturas")
      expect(asked("inbox").map(({ given }) => given)).toEqual([{ follow: true, after: 0 }, { follow: true, after: 4 }])
    }))

  test("asks again for what could not be written, and wakes the chat with it", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" })
      // As the real one: what is open after the position, each time that somebody asks
      others.answers["inbox"] = ({ after }: { after: number }) =>
        Stream.concat(Stream.fromIterable([{ version }, ...[signal(4)].filter(({ seq }) => seq > after)]), Stream.never)
      yield* failsOnce("insert", "wake", start)
      const waiting = yield* Effect.forkChild(waitForWake("chat-1", Effect.succeed(["facturas"])))
      yield* until(() => asked("inbox").length > 1)
      yield* aWhile
      expect(asked("inbox").slice(0, 2).map(({ given }) => given)).toEqual([{ follow: true, after: 0 }, { follow: true, after: 0 }])
      expect(yield* Fiber.join(waiting)).toBe("needed")
    }))

  test("tells a new chat what the one before did not close", () =>
    Effect.gen(function*() {
      disk.turns = 200
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" })
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(4))
      yield* aWhile
      inboxes.clear()
      owner.register(folder, { tool: "claude", id: "chat-2" })
      yield* following("facturas")
      expect(asked("inbox").at(-1)!.given).toEqual({ follow: true, after: 0 })
      yield* arrives("facturas", signal(4))
      expect(yield* woken("chat-2", ["facturas"])).toBe("needed")
    }))
})

describe("the notifier, for a chat of Codex", () => {
  const line = ["codex", "queue", "--thread", "thread-1", "--message", wakeLine]

  test("puts one line in its queue until the chat takes what it was for", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "codex", id: "thread-1" })
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(4), signal(5))
      yield* until(() => codex.calls.length > 0)
      yield* arrives("facturas", signal(6))
      yield* aWhile
      expect(codex.calls).toEqual([line])
      yield* take(yield* notTaken("thread-1", ["facturas"]))
      yield* aWhile
      expect(codex.calls).toEqual([line])
      yield* arrives("facturas", signal(7))
      yield* until(() => codex.calls.length > 1)
      expect(codex.calls).toEqual([line, line])
    }))

  test("sends another when one arrived while the chat took the others", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "codex", id: "thread-1" })
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(4))
      yield* until(() => codex.calls.length > 0)
      const read = yield* notTaken("thread-1", ["facturas"])
      yield* arrives("facturas", signal(5))
      yield* aWhile
      yield* take(read)
      yield* until(() => codex.calls.length > 1)
      yield* aWhile
      expect(codex.calls).toHaveLength(2)
    }))

  test("sends no second line after it is started again, nor for the other project of the same chat", () =>
    Effect.gen(function*() {
      owner.portfolio(["facturas", "agenda"], { tool: "codex", id: "thread-1" })
      const first = yield* start
      yield* following("facturas")
      yield* following("agenda")
      yield* arrives("facturas", signal(4))
      yield* until(() => codex.calls.length > 0)
      yield* arrives("agenda", signal(9))
      yield* aWhile
      yield* Fiber.interrupt(first)
      yield* start
      yield* aWhile
      expect(codex.calls).toEqual([line])
    }))

  test("killed before the queue answered, the next one gives the chat time to take it, and only then sends another", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "codex", id: "thread-1" })
      codex.ends = false
      const first = yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(4))
      yield* until(() => codex.calls.length > 0)
      yield* Fiber.interrupt(first)
      codex.ends = true
      const second = yield* start
      yield* aWhile
      expect(codex.calls).toEqual([line])
      // The line was there, and the chat took it
      yield* take(yield* notTaken("thread-1", ["facturas"]))
      for (let minute = 0; minute < 4; minute++) yield* aWhile
      expect(codex.calls).toEqual([line])

      codex.ends = false
      yield* following("facturas")
      yield* arrives("facturas", signal(5))
      yield* until(() => codex.calls.length > 1)
      yield* Fiber.interrupt(second)
      codex.ends = true
      yield* start
      yield* aWhile
      expect(codex.calls).toEqual([line, line])
      yield* until(() => codex.calls.length > 2)
      for (let minute = 0; minute < 4; minute++) yield* aWhile
      expect(codex.calls).toEqual([line, line, line])
    }))

  test("tries again when the queue does not take it", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "codex", id: "thread-1" })
      codex.code = 1
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(4))
      yield* until(() => codex.calls.length > 0)
      const first = yield* Clock.currentTimeMillis
      yield* until(() => codex.calls.length > 1)
      // It knows that the line is not there, and does not wait as when it is not sure
      expect((yield* Clock.currentTimeMillis) - first).toBeLessThan(90_000)
      codex.code = 0
      yield* until(() => codex.calls.length > 2)
      yield* aWhile
      yield* aWhile
      expect(codex.calls).toHaveLength(3)
    }))
})

describe("the notifier, for a project on a server", () => {
  test("cuts a connection that says nothing for 40 seconds, and goes on from where it was", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(6, false))
      for (let beat = 0; beat < 6; beat++) {
        for (let second = 0; second < 15; second++) yield* aSecond
        yield* arrives("facturas", { at, serving: [4310] })
      }
      expect(asked("inbox")).toHaveLength(1)
      expect(others.ports.slice(0, 5)).toEqual(Array.from({ length: 5 }, () => ({ project: "facturas", serving: [4310] })))
      inboxes.clear()
      yield* following("facturas")
      expect(asked("inbox").map(({ given }) => given)).toEqual([{ follow: true, after: 0 }, { follow: true, after: 6 }])
    }))

  test("opens no port for a project of this computer, and goes on when one of a server cannot be opened", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      owner.project("agenda", { tool: "claude", id: "chat-2" })
      others.onPorts(Effect.fail(new Unavailable({ needs: "the port 4310", says: "somebody has it" })))
      yield* start
      yield* following("facturas")
      yield* following("agenda")
      yield* arrives("agenda", { at, serving: [4310] })
      yield* arrives("facturas", { at, serving: [4310] }, signal(8))
      expect(yield* woken("chat-1", ["facturas"])).toBe("needed")
      expect(others.ports).toEqual([{ project: "facturas", serving: [4310] }])
      expect(asked("inbox")).toHaveLength(1)
    }))

  test("an hour with no connection loses nothing: what was kept goes, and what the server has comes from where it was", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      const { row, rows, transaction } = yield* MachineStore
      yield* start
      yield* following("facturas")
      yield* arrives("facturas", signal(6))
      expect(yield* woken("chat-1", ["facturas"])).toBe("needed")

      const connected = others.answers["inbox"]!
      const none = Stream.fail(new Unavailable({ needs: "server", says: "no connection" }))
      let isCut = true
      others.answers["inbox"] = (given, project) => (isCut ? none : connected(given, project))
      const request_id = Uuid.make("00000000-0000-4000-8000-000000000001")
      others.onKept(Effect.suspend(() =>
        isCut
          ? Effect.fail(new Unavailable({ needs: "server", says: "no connection" }))
          : Effect.as(Effect.orDie(transaction((tx) => tx.remove("pending", { request_id }))), [])))
      yield* transaction((tx) =>
        tx.insert("pending", { project: facturas, request_id, program: Text.make("answer"), arguments: [], input_path: null, at: tx.at, tried_at: null }))
      inboxes.clear()
      const before = asked("inbox").length
      for (let step = 0; step < 3600 / 5; step++) yield* Effect.andThen(pass("5 seconds"), diskAnswered)
      expect(yield* row("pending", {})).toBeDefined()
      // It never stops trying, and never two at once
      const tries = asked("inbox").length - before
      expect(tries).toBeGreaterThan(600)
      expect(tries).toBeLessThanOrEqual(720)

      isCut = false
      yield* following("facturas")
      expect(asked("inbox").at(-1)!.given).toEqual({ follow: true, after: 6 })
      yield* arrives("facturas", signal(7), signal(8, false), signal(9))
      yield* aWhile
      expect(yield* row("pending", {})).toBeUndefined()
      expect((yield* rows("wake", { chat: "chat-1" }, { order: ["event_seq"] })).map(({ event_seq }) => event_seq)).toEqual([6, 7, 9])
    }))

  test("tries again while there is no connection, and the other projects go on", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      owner.project("agenda", { tool: "claude", id: "chat-2" })
      const connected = others.answers["inbox"]!
      others.answers["inbox"] = (given, project) =>
        project!.name === "facturas" ? Stream.fail(new Unavailable({ needs: "server", says: "no connection" })) : connected(given, project)
      yield* start
      yield* until(() => asked("inbox").length > 3)
      yield* arrives("agenda", signal(1))
      expect(yield* woken("chat-2", ["agenda"])).toBe("needed")
      others.answers["inbox"] = connected
      yield* following("facturas")
      yield* arrives("facturas", signal(8))
      expect(yield* woken("chat-1", ["facturas"])).toBe("needed")
    }))

  test("does nothing with a server of another version", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      others.answers["inbox"] = () => Stream.make({ version: "3.1.0" }, signal(8))
      yield* start
      yield* until(() => asked("inbox").length > 2)
      expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])
      expect((yield* Effect.flip(checkRelease("server", "3.1.0"))).message).toContain("Update this computer")
      expect((yield* Effect.flip(checkRelease("server", "1.9.9"))).message).toContain("Update server")
      yield* checkRelease("server", version.replace(/\d+$/, "99"))
    }))

  test("sends what was kept, and what the server refuses wakes the chat", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      const { row, transaction } = yield* MachineStore
      const ids = [1, 2].map((digit) => Uuid.make(`00000000-0000-4000-8000-00000000000${digit}`))
      yield* transaction((tx) =>
        Effect.forEach(ids, (request_id) =>
          tx.insert("pending", { project: facturas, request_id, program: Text.make("answer"), arguments: [], input_path: null, at: tx.at, tried_at: null })))
      let tries = 0
      others.onKept(Effect.suspend(() => {
        tries += 1
        return tries < 3
          ? Effect.fail(new Unavailable({ needs: "server", says: "no connection" }))
          : Effect.as(
            Effect.orDie(transaction((tx) => tx.remove("pending", { request_id: ids[0]! }))),
            [{ requestId: ids[1]!, program: "answer", says: "it was answered already" }]
          )
      }))
      yield* start
      const waiting = yield* Effect.forkChild(waitForWake("chat-1", Effect.succeed(["facturas"])))
      yield* until(() => waiting.pollUnsafe() !== undefined)
      expect(yield* Fiber.join(waiting)).toBe("needed")
      const folder = refusedFolder(join(owner.home, ".mstack"), "facturas")
      expect(JSON.parse(readFileSync(join(folder, `${ids[1]}.json`), "utf8"))).toMatchObject({ program: "answer", says: "it was answered already" })
      expect(yield* row("pending", {})).toBeUndefined()
      yield* aWhile
      expect(tries).toBe(3)
      expect(readdirSync(folder)).toHaveLength(1)
    }))
})

describe("what a server refused", () => {
  test("comes to the chat once, also while it reads its inbox", () =>
    Effect.gen(function*() {
      const folder = owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      const project = { name: "facturas", path: join(owner.root, "facturas"), host: "server", controller: folder }
      const caller = { _tag: "Controller", tool: "claude", chat: "chat-1" } as const
      const reading = yield* Queue.unbounded<"go on">()
      const inbox = (before: Effect.Effect<unknown>) =>
        readInbox(caller, ["facturas"], Effect.map(Effect.andThen(before, refusedItems(project)), (items) => ({ items, unread: [] }))).pipe(
          Effect.provideService(Place, owner.place(folder))
        )
      const first = yield* Effect.forkChild(inbox(Queue.take(reading)), { startImmediately: true })
      yield* diskAnswered
      const request_id = Uuid.make("00000000-0000-4000-8000-000000000001")
      yield* (yield* MachineStore).transaction((tx) =>
        tx.insert("pending", { project: facturas, request_id, program: Text.make("answer"), arguments: [], input_path: null, at: tx.at, tried_at: null }))
      let isRefused = false
      others.onKept(Effect.sync(() => {
        isRefused = true
        return [{ requestId: request_id, program: "answer", says: "it was answered already" }]
      }))
      yield* start
      yield* until(() => isRefused)
      yield* aSecond
      yield* Queue.offer(reading, "go on")
      const read = (yield* Fiber.join(first)).items.length
      yield* aWhile
      const wakes = (yield* notTaken("chat-1", ["facturas"])).length
      expect({ read, wakes }).toEqual({ read: 0, wakes: 1 })
      expect((yield* inbox(Effect.void)).items).toHaveLength(1)
      yield* aWhile
      expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])
    }))

  test("wakes the chat also when that could not be written the first time", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" }, "server")
      const { row, transaction } = yield* MachineStore
      const request_id = Uuid.make("00000000-0000-4000-8000-000000000001")
      yield* transaction((tx) =>
        tx.insert("pending", { project: facturas, request_id, program: Text.make("answer"), arguments: [], input_path: null, at: tx.at, tried_at: null }))
      others.onKept(Effect.succeed([{ requestId: request_id, program: "answer", says: "it was answered already" }]))
      yield* failsOnce("put", "wake", start)
      const waiting = yield* Effect.forkChild(waitForWake("chat-1", Effect.succeed(["facturas"])))
      yield* until(() => waiting.pollUnsafe() !== undefined)
      yield* aWhile
      expect(yield* row("pending", {})).toBeUndefined()
    }))
})

describe("the notifier", () => {
  test("is one for each computer", () =>
    Effect.gen(function*() {
      yield* start
      yield* aWhile
      expect(yield* Effect.flip(runNotifier)).toMatchObject({ _tag: "Refused", rule: "already-running" })
    }))

  test("ends, with all that it was doing, when another one took its place while it was stopped", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "codex", id: "thread-1" })
      const first = yield* start
      yield* following("facturas")
      const { row, transaction } = yield* MachineStore
      const holder = "another"
      const expires_at = Time.make("2999-01-01T00:00:00.000Z")
      yield* transaction((tx) => tx.put("lease", { name: "notifier", holder, expires_at }))
      yield* arrives("facturas", signal(4))
      expect(yield* Effect.flip(Fiber.join(first))).toMatchObject({ _tag: "Refused", rule: "already-running" })
      yield* transaction((tx) => tx.put("wake", { project: facturas, chat: "thread-1", event_seq: 5, at: tx.at, taken_at: null }))
      const calls = codex.calls.length
      yield* aWhile
      expect(codex.calls).toHaveLength(calls)
      // It does not take the lease of the other one with it
      expect(yield* row("lease", { name: "notifier" })).toMatchObject({ holder })
    }))

  test("follows a project that is added, and leaves one that is taken out", () =>
    Effect.gen(function*() {
      disk.turns = 200
      yield* start
      yield* aWhile
      expect(existsSync(join(owner.home, ".mstack", "projects.yaml"))).toBe(false)
      owner.project("facturas", { tool: "claude", id: "chat-1" })
      yield* following("facturas")
      owner.forget("facturas")
      yield* aWhile
      yield* arrives("facturas", signal(4))
      yield* aWhile
      expect(yield* notTaken("chat-1", ["facturas"])).toEqual([])
    }))

  test("goes on with what it knew when the list of projects is damaged", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" })
      yield* start
      yield* following("facturas")
      owner.write(join(owner.home, ".mstack", "projects.yaml"), "projects: [")
      yield* aWhile
      yield* arrives("facturas", signal(4))
      expect(yield* woken("chat-1", ["facturas"])).toBe("needed")
      expect(asked("inbox")).toHaveLength(2)
    }))

  test("starts a task again when it breaks for something that nobody foresaw", () =>
    Effect.gen(function*() {
      owner.project("facturas", { tool: "claude", id: "chat-1" })
      const working = others.answers["inbox"]!
      others.answers["inbox"] = () => Stream.die(new TypeError("not foreseen"))
      yield* start
      yield* until(() => asked("inbox").length > 1)
      others.answers["inbox"] = working
      yield* following("facturas")
      yield* arrives("facturas", signal(4))
      expect(yield* woken("chat-1", ["facturas"])).toBe("needed")
    }))

  test("writes the page when something changes, several changes once, and each minute while the project answers", () =>
    Effect.gen(function*() {
      owner.project("facturas", null)
      yield* start
      yield* following("facturas")
      yield* aWhile
      expect(asked("board")).toHaveLength(0)
      yield* following("facturas")
      yield* arrives("facturas", signal(1), signal(2, false), signal(3))
      yield* until(() => asked("board").length > 0)
      for (let second = 0; second < 30; second++) {
        yield* arrives("facturas", { at, serving: [] })
        yield* aSecond
      }
      expect(asked("board")).toHaveLength(1)
      for (let second = 0; second < 60; second++) {
        yield* arrives("facturas", { at, serving: [] })
        yield* aSecond
      }
      expect(asked("board")).toHaveLength(2)
    }))
})
