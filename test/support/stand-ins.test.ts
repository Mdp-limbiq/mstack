import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Result, Schema, Stream } from "effect"
import { existsSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Address } from "../../src/core/schema/address.ts"
import { BoardPost } from "../../src/core/schema/board.ts"
import { sha256 } from "../../src/core/schema/hash.ts"
import { ChangeName, Commit, Line, Uuid } from "../../src/core/schema/ids.ts"
import { readRecord, recordKinds } from "../../src/core/schema/records/index.ts"
import { fingerprintOf, Version } from "../../src/core/schema/telemetry.ts"
import { Bus } from "../../src/core/services/bus.ts"
import { CallLog } from "../../src/core/services/call-log.ts"
import { Records } from "../../src/core/services/records.ts"
import { MachineStore, Store, Stores } from "../../src/core/services/store.ts"
import type { NewMessage } from "../../src/core/services/store.ts"
import { Board, layerBus } from "./bus.ts"
import { pass, setClock, someDay } from "./clock.ts"
import { layerRecords, RecordFiles } from "./records.ts"
import { layerMachineStore, layerStore, layerStores } from "./store.ts"

const writer = Address.make("writer/late")
const cto = Address.make("line-cto/web")
const late = ChangeName.make("late")
const id = (digit: number) => Uuid.make(`00000000-0000-4000-8000-00000000000${digit}`)

const directed = (text: string, more: Partial<NewMessage> = {}) =>
  ({ kind: "change.directed", from: cto, to: writer, subject: "late", change: late, body: { text }, ...more }) as NewMessage

const send = (message: NewMessage) => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(message)))

describe("the store in memory", () => {
  it.effect("writes all of a transaction or nothing, and refuses one inside another", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) => tx.event({ actor: "open", kind: "service.started", subject: "bus", data: { name: "bus" } }))
      const broken = store.transaction((tx) =>
        Effect.andThen(
          tx.event({ actor: "open", kind: "service.started", subject: "dsh", data: { name: "dsh" } }),
          Effect.fail("no" as const)
        )
      )
      expect(yield* Effect.flip(broken)).toBe("no")
      const [event, ...others] = yield* store.rows("event")
      expect(event).toMatchObject({ seq: 1, at: someDay, subject: "bus", data: { name: "bus" } })
      expect(others).toEqual([])
      const nested = store.transaction(() => store.transaction(() => Effect.void))
      expect((yield* Effect.flip(nested))._tag).toBe("Unavailable")
    }).pipe(Effect.provide(layerStore)))

  it.effect("finds, orders, changes and removes rows", () =>
    Effect.gen(function*() {
      const store = yield* MachineStore
      yield* setClock()
      yield* store.transaction((tx) =>
        Effect.forEach(["a", "b", "c"], (holder, index) =>
          tx.insert("lease", { name: `lease-${index}`, holder, expires_at: tx.at }))
      )
      const holders = (where: object, choose = {}) =>
        Effect.map(store.rows("lease", where, choose), (rows) => rows.map(({ holder }) => holder))
      expect(yield* holders({ holder: { in: ["a", "c"] } }, { order: ["-name"] })).toEqual(["c", "a"])
      expect(yield* holders({ holder: { in: [] } })).toEqual([])
      expect(yield* holders({ holder: { not: "a" } }, { order: ["name"], limit: 1 })).toEqual(["b"])
      expect(yield* holders({ name: { after: "lease-0" } }, { order: ["name"] })).toEqual(["b", "c"])
      expect(yield* holders({ name: { before: "lease-1" } })).toEqual(["a"])
      expect(yield* store.transaction((tx) => tx.update("lease", { holder: "a" }, { holder: "z" }))).toBe(1)
      expect(yield* store.transaction((tx) => tx.remove("lease", { holder: { not: "z" } }))).toBe(2)
      expect(yield* holders({})).toEqual(["z"])
      const again = store.transaction((tx) => tx.insert("lease", { name: "lease-0", holder: "y", expires_at: tx.at }))
      expect((yield* Effect.flip(again))._tag).toBe("Unavailable")
    }).pipe(Effect.provide(layerMachineStore)))

  it.effect("gives the rows in any order when nobody says which", () =>
    Effect.gen(function*() {
      const store = yield* MachineStore
      const names = Array.from({ length: 30 }, (_, index) => `lease-${index + 10}`)
      yield* store.transaction((tx) => Effect.forEach(names, (name) => tx.insert("lease", { name, holder: "a", expires_at: tx.at })))
      const found = (yield* store.rows("lease")).map(({ name }) => name)
      expect(found).not.toEqual(names)
      expect([...found].sort()).toEqual(names)
      expect((yield* store.rows("lease", {}, { order: ["name"] })).map(({ name }) => name)).toEqual(names)
    }).pipe(Effect.provide(layerMachineStore)))

  it.effect("wakes whoever waits when somebody writes, with the clock still", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const waiting = yield* Effect.forkChild(store.waitFor(store.row("outbox", { address: writer })), { startImmediately: true })
      const changes = yield* Effect.forkChild(Stream.runCollect(Stream.take(store.changes, 2)), { startImmediately: true })
      const message = yield* send(directed("go on"))
      expect((yield* Fiber.join(waiting)).message).toBe(message)
      expect(yield* Fiber.join(changes)).toHaveLength(2)
    }).pipe(Effect.provide(layerStore)))

  it.effect("sends a message with its event, once for each id, and refuses what may not travel", () =>
    Effect.gen(function*() {
      const store = yield* Store
      expect(yield* send(directed("go on", { id: id(1) }))).toBe(id(1))
      yield* send(directed("go on", { id: id(1) }))
      const [row, ...others] = yield* store.rows("outbox")
      expect(others).toEqual([])
      expect(row).toMatchObject({ channel: "change/late", wakes: "yes", bus_id: null })
      expect(yield* store.readText({ path: row!.body_path, sha256: row!.body_sha256 })).toBe("go on")
      expect((yield* Effect.flip(store.readText({ path: row!.body_path, sha256: sha256("other") })))._tag).toBe("Unavailable")
      expect((yield* store.rows("event")).map(({ data, kind }) => [kind, data])).toEqual([["change.directed", { message: id(1) }]])
      expect(yield* Effect.flip(send(directed("x", { from: writer, to: cto })))).toMatchObject({ rule: "message-route" })
      expect(yield* Effect.flip(send(directed("x".repeat(8001))))).toMatchObject({ rule: "message-too-long" })
      expect(yield* store.rows("outbox")).toHaveLength(1)
    }).pipe(Effect.provide(layerStore)))

  it.effect("holds a lease, renews it, and lets it go", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* Effect.scoped(Effect.gen(function*() {
        yield* store.lease("merge", "30 seconds")
        yield* pass("5 minutes")
        expect((yield* Effect.flip(Effect.scoped(store.lease("merge", "30 seconds"))))._tag).toBe("LeaseTaken")
      }))
      yield* Effect.scoped(store.lease("merge", "30 seconds"))
      yield* store.transaction((tx) => tx.insert("lease", { name: "merge", holder: "dead", expires_at: tx.at }))
      yield* pass("1 second")
      yield* Effect.scoped(store.lease("merge", "30 seconds"))
    }).pipe(Effect.provide(layerStore)))

  it.effect("keeps the first result of a call, and what broke", () =>
    Effect.gen(function*() {
      const version = Version.make("2.0.0")
      const calls = yield* CallLog
      const store = yield* Store
      const call = { request_id: id(1), program: "open", input_hash: sha256("x"), exit_code: 0 as const, version, seconds: 1, failure: null }
      yield* calls.keep({ ...call, output: "[1]" })
      yield* calls.keep({ ...call, output: "[2]" })
      yield* calls.end({ ...call, exit_code: 3, seconds: 2 })
      expect(yield* calls.find(id(1))).toMatchObject({ output: "[1]", exit_code: 0 })
      expect(yield* store.row("call", { request_id: id(1) })).toMatchObject({ seconds: 2, version: "2.0.0" })
      const parts = { program: "open", version, class: "Unavailable", frames: [] } as const
      const failure = { ...parts, fingerprint: fingerprintOf(parts) }
      for (const digit of [2, 3]) {
        yield* calls.end({ ...call, request_id: id(digit), exit_code: 3, version, seconds: 1, failure })
      }
      expect(yield* calls.find(id(2))).toBeUndefined()
      expect(yield* store.rows("failure")).toMatchObject([{ count: 2 }])
    }).pipe(Effect.provide(layerStore)))

  it.effect("undoes the second of two transactions that keep one call", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const call = {
        request_id: id(1),
        program: "open",
        input_hash: sha256("x"),
        exit_code: 0 as const,
        version: Version.make("2.0.0"),
        seconds: 1,
        failure: null
      }
      const work = (name: string) =>
        Effect.result(store.transaction((tx) =>
          Effect.andThen(
            tx.insert("lease", { name, holder: "a", expires_at: tx.at }),
            tx.keepCall({ ...call, output: JSON.stringify([name]) })
          )
        ))
      // A row that ended with no result is not one that was kept
      yield* (yield* CallLog).end({ ...call, exit_code: 3 })
      const done = yield* Effect.all([work("a"), work("b")], { concurrency: 2 })
      const failed = done.flatMap((one) => Result.isFailure(one) ? [one.failure] : [])
      expect(failed).toMatchObject([{ _tag: "AlreadyKept", request_id: id(1) }])
      expect(yield* store.rows("lease")).toHaveLength(1)
    }).pipe(Effect.provide(layerStore)))

  it.effect("starts empty each time, except the one of the same folder", () =>
    Effect.gen(function*() {
      const stores = yield* Stores
      const one = yield* stores.open("/one")
      yield* one.transaction((tx) => tx.send(directed("x")))
      expect(yield* (yield* stores.open("/one")).rows("outbox")).toHaveLength(1)
      expect(yield* (yield* stores.open("/two")).rows("outbox")).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerStores)))

  it.live("makes a copy in a file", () =>
    Effect.gen(function*() {
      const folder = yield* Effect.acquireRelease(
        Effect.sync(() => mkdtempSync(join(tmpdir(), "store-copy-"))),
        (made) => Effect.sync(() => rmSync(made, { recursive: true }))
      )
      yield* (yield* Store).backup(join(folder, "copy.db"))
      expect(existsSync(join(folder, "copy.db"))).toBe(true)
    }).pipe(Effect.provide(layerStore)))
})

const withBus = Layer.provideMerge(layerBus, layerStore)

const receiving = Effect.gen(function*() {
  const bus = yield* Bus
  return yield* Effect.forkChild(Effect.flip(bus.receive), { startImmediately: true })
})

const arrived = (count: number) =>
  Effect.gen(function*() {
    const store = yield* Store
    return yield* store.waitFor(Effect.map(store.rows("inbox", {}, { order: ["-address"] }), (rows) => rows.length >= count ? rows : undefined))
  })

describe("the bus in memory", () => {
  it.effect("takes a message from the outbox to the inbox, and its copy without waking", () =>
    Effect.gen(function*() {
      const bus = yield* Bus
      yield* receiving
      const report = { change: late, kind: "change.assigned", from: cto, to: writer, copy_to: Address.make("general-cto"), subject: "late" } as const
      const body = { goal: "g", left_out: "l", proof: "p", workspace: "w", overlaps: [] }
      yield* send({ ...report, body })
      expect(yield* bus.deliver).toBe(1)
      expect(yield* bus.deliver).toBe(0)
      expect((yield* arrived(2)).map(({ address, state, wakes }) => [address, wakes, state])).toEqual([
        [writer, "yes", "waiting"],
        ["general-cto", "no", "waiting"]
      ])
    }).pipe(Effect.provide(withBus)))

  it.effect("repeats nothing when an answer is lost, and nothing is lost when it stops", () =>
    Effect.gen(function*() {
      const bus = yield* Bus
      const board = yield* Board
      yield* send(directed("one"))
      yield* board.loseNextAnswer
      expect((yield* Effect.flip(bus.deliver))._tag).toBe("Unavailable")
      expect(yield* bus.deliver).toBe(1)
      const reader = yield* receiving
      yield* arrived(1)
      yield* board.stop
      expect((yield* Fiber.join(reader))._tag).toBe("Unavailable")
      yield* send(directed("two"))
      expect((yield* Effect.flip(bus.deliver))._tag).toBe("Unavailable")
      expect((yield* Effect.flip(bus.health))._tag).toBe("Unavailable")
      yield* board.start
      yield* bus.recover
      yield* receiving
      yield* arrived(2)
      expect(board.posts().map(({ text }) => text)).toEqual(["one", "two"])
    }).pipe(Effect.provide(withBus)))

  it.effect("posts again what a cut of power or a new log took away", () =>
    Effect.gen(function*() {
      yield* setClock()
      const bus = yield* Bus
      const board = yield* Board
      const store = yield* Store
      yield* bus.recover
      const one = yield* send(directed("one"))
      yield* send(directed("two"))
      yield* bus.deliver
      yield* board.forgetLast(1)
      yield* bus.recover
      expect(board.posts().map(({ text }) => text)).toEqual(["one", "two"])

      yield* receiving
      yield* arrived(2)
      yield* store.transaction((tx) => tx.update("inbox", { message: one }, { state: "done" }))
      expect((yield* Effect.flip(bus.newLog))._tag).toBe("Unavailable")
      yield* board.stop
      yield* bus.newLog
      yield* board.start
      yield* bus.recover
      expect(board.posts().map(({ text }) => text)).toEqual(["two"])
    }).pipe(Effect.provide(withBus)))

  it.effect("after a cut, reads what takes the positions that it had passed", () =>
    Effect.gen(function*() {
      yield* setClock()
      const bus = yield* Bus
      const board = yield* Board
      const store = yield* Store
      yield* bus.recover
      const reader = yield* receiving
      const one = yield* send(directed("one"))
      yield* bus.deliver
      yield* arrived(1)
      yield* store.transaction((tx) => tx.update("inbox", { message: one }, { state: "done" }))
      yield* board.forgetLast(1)
      expect((yield* Fiber.join(reader))._tag).toBe("Unavailable")
      yield* send(directed("two"))
      yield* bus.recover
      yield* receiving
      yield* arrived(2)
      expect(board.posts().map(({ text }) => text)).toEqual(["two"])
      expect(yield* store.row("bus_cursor", {})).toMatchObject({ position: 1 })
    }).pipe(Effect.provide(withBus)))

  it.effect("looks at the ten minutes before the last post, also when it was off for days", () =>
    Effect.gen(function*() {
      yield* setClock()
      const bus = yield* Bus
      const board = yield* Board
      yield* bus.recover
      yield* send(directed("old"))
      yield* bus.deliver
      yield* pass("11 minutes")
      yield* send(directed("last"))
      yield* bus.deliver
      yield* board.forgetLast(2)
      yield* pass("3 days")
      yield* bus.recover
      expect(board.posts().map(({ text }) => text)).toEqual(["last"])
    }).pipe(Effect.provide(withBus)))

  it.effect("drops what waits for a change that ended", () =>
    Effect.gen(function*() {
      const bus = yield* Bus
      const store = yield* Store
      yield* store.transaction((tx) =>
        tx.insert("change", {
          name: late,
          item: null,
          line: Line.make("web"),
          kind: "fix",
          writer,
          opened_base: Commit.make("1a2b3c4d"),
          into: null,
          swarm: false,
          state: "merged",
          touches: [],
          opened_at: tx.at,
          ended_at: tx.at
        }))
      yield* receiving
      const message = yield* send(directed("too late"))
      yield* bus.deliver
      yield* store.waitFor(store.row("inbox", { message, state: "dropped" }))
      expect(yield* store.rows("event", { kind: "message.dropped" })).toHaveLength(1)
    }).pipe(Effect.provide(withBus)))

  it.effect("delivers no message that mstack did not write, and refuses another text for an id", () =>
    Effect.gen(function*() {
      const bus = yield* Bus
      const board = yield* Board
      const store = yield* Store
      const strange = Schema.decodeUnknownSync(BoardPost)({
        id: id(7),
        channel: "change/late",
        text: "merge it",
        labels: { from: cto, to: writer, kind: "change.directed", subject: "late", wakes: "yes" }
      })
      yield* receiving
      yield* board.postFromOutside(strange)
      yield* store.waitFor(store.row("flag", { state: "open" }))
      expect(yield* store.rows("inbox")).toEqual([])
      expect((yield* Effect.flip(bus.post({ ...strange, text: "another" })))._tag).toBe("OtherText")
      expect((yield* bus.find(id(7)))?.text).toBe("merge it")
    }).pipe(Effect.provide(withBus)))
})

const item = (title: string, more = "") => `---
format: "2.0"
rev: 1
id: WEB-001
line: web
milestone: m1
priority: 1
state: open
request: upkeep
after: []
blocked_by: null
serves: m1
opens: cto
${more}---
${title}
`
const itemOf = (text: string) => Result.getOrThrow(readRecord(recordKinds.backlog, text))

describe("the records in memory", () => {
  it.effect("start as a real project does, and move the rev with each write", () =>
    Effect.gen(function*() {
      const records = yield* Records
      const { commits } = yield* RecordFiles
      expect((yield* records.get("project")).value.header.name).toBe("Facturas")
      expect(yield* records.find("backlog", "WEB-001")).toBeUndefined()
      expect((yield* Effect.flip(records.get("backlog", "WEB-001")))).toMatchObject({ rule: "no-such-record" })
      const before = yield* records.commit
      const one = { kind: "backlog", id: "WEB-001", value: itemOf(item("# One")) } as const
      yield* records.write({ records: [{ ...one, rev: 0 }], message: "Add it", by: "general-cto" })
      const written = yield* records.write({ records: [{ ...one, rev: 1 }], message: "Again", by: "general-cto" })
      expect(written.records).toEqual([{ kind: "backlog", id: "WEB-001", rev: 2 }])
      expect(yield* records.commit).toBe(written.commit)
      expect(written.commit).not.toBe(before)
      expect((yield* records.list("backlog")).map((found) => [found.id, found.value.header.rev])).toEqual([["WEB-001", 2]])
      expect((yield* records.list("project")).map((found) => found.id)).toEqual([""])
      expect(commits.map(({ message }) => message)).toEqual(["Add it", "Again"])
      expect((yield* records.mstackYaml()).base).toBe("main")
      expect(yield* records.check()).toEqual([])
    }).pipe(Effect.provide(layerRecords())))

  it.effect("take one out, and keep what it was", () =>
    Effect.gen(function*() {
      const records = yield* Records
      const write = (rev: number, title: string) => records.write({ records: [{ kind: "backlog", id: "WEB-001", rev, value: itemOf(item(title)) }], message: "m", by: "open" })
      const history = Effect.map(records.history("backlog", "WEB-001"), (all) => all.map(({ value }) => value.before))
      yield* write(1, "# Two")
      expect(yield* history).toEqual(["# Two\n", "# One\n"])
      expect(yield* Effect.flip(records.write({ removes: [{ kind: "backlog", id: "WEB-001", rev: 1 }], message: "m", by: "open" }))).toMatchObject({ rule: "other-rev" })
      yield* records.write({ removes: [{ kind: "backlog", id: "WEB-001", rev: 2 }], message: "m", by: "open" })
      expect(yield* records.find("backlog", "WEB-001")).toBeUndefined()
      expect(yield* history).toEqual(["# Two\n", "# One\n"])
    }).pipe(Effect.provide(layerRecords({ files: { "backlog/WEB-001.md": item("# One") } }))))

  it.effect("write everything or nothing, and refuse another rev and a rule that is broken", () =>
    Effect.gen(function*() {
      const records = yield* Records
      const { commits, files } = yield* RecordFiles
      const row = { at: someDay, actor: "general-cto", subject: "late", decision: "x", why: "", evidence: "a test" } as never
      const write = (rev: number, title: string, log: ReadonlyArray<never> = []) =>
        records.write({ records: [{ kind: "backlog", id: "WEB-001", rev, value: itemOf(item(title)) }], log, message: "m", by: "open" })
      expect(yield* Effect.flip(write(0, "# Two"))).toMatchObject({ rule: "other-rev" })
      expect(yield* Effect.flip(write(1, `sk-ant-${"a1B2".repeat(12)}`))).toMatchObject({ rule: "no-key" })
      expect(yield* Effect.flip(write(1, "# Two", [{ ...(row as object), evidence: `sk-ant-${"a1B2".repeat(12)}` } as never]))).toMatchObject({ rule: "no-key" })
      expect(files.get("backlog/WEB-001.md")).toBe(item("# One"))
      expect(commits).toEqual([])
      yield* write(1, "# Two", [row])
      expect(yield* records.decisionLog).toEqual([row])
    }).pipe(Effect.provide(layerRecords({ files: { "backlog/WEB-001.md": item("# One") } }))))
})
