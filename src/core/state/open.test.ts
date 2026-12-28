import { describe, expect, it } from "@effect/vitest"
import { Deferred, Duration, Effect, Fiber, Layer, Logger, Stream } from "effect"
import type { Scope } from "effect"
import { TestClock } from "effect/testing"
import { spawnSync } from "node:child_process"
import { statSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"
import { layerRecords } from "../../../test/support/records.ts"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { layer as layerFiles } from "../../platform/files.ts"
import { layer as layerProcesses } from "../../platform/process.ts"
import { AccountId, Time, TreeKey, Uuid } from "../schema/ids.ts"
import { sha256 } from "../schema/hash.ts"
import { Version } from "../schema/telemetry.ts"
import { Address } from "../schema/address.ts"
import { FileFailed, Files, Processes } from "../services/platform.ts"
import { MachineStore, Store, Stores } from "../services/store.ts"
import { asAnother, machineIn, newRoot, placeIn, storeIn } from "./fixtures/project.ts"
import { layerStore, layerStores } from "./index.ts"
import { copyOfTheNight } from "./nightly.ts"
import { markWhatWasCut } from "./recover.ts"

const system = Layer.mergeAll(layerFiles, layerProcesses)
const programs = join(import.meta.dirname, "fixtures", "writes.ts")
const id = (digit: number) => Uuid.make(`00000000-0000-4000-8000-00000000000${digit}`)
const started = (name: string) => ({ actor: "supervise", kind: "service.started", subject: name, data: { name } }) as const
const question = (text: string) =>
  ({ kind: "question", from: Address.make("line-cto/web"), to: Address.make("general-cto"), subject: "late", body: { text } }) as const
const databaseOf = (root: string) => join(root, "project", ".mstack", "state", "state.db")
const events = Effect.flatMap(Store, (store) => store.rows("event", {}, { order: ["seq"] }))

describe("several processes", () => {
  it.live("that open a new store and write at once lose nothing", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const processes = yield* Processes
      const writers = ["a", "b", "c"]
      const ends = yield* Effect.forEach(writers, (who) => processes.run(process.execPath, [programs, "count", root, who, "100"]), {
        concurrency: "unbounded"
      })
      expect(ends).toEqual(writers.map(() => ({ exitCode: 0, stdout: ".".repeat(100), stderr: "" })))
      yield* Effect.gen(function*() {
        const all = yield* events
        expect((yield* (yield* Store).row("bus_cursor", {}))?.position).toBe(300)
        expect(all.map(({ seq }) => seq)).toEqual(Array.from({ length: 300 }, (_, index) => index + 1))
        // The hour of a transaction is not before the one of the transaction before it
        expect(all.map(({ at }) => at)).toEqual(all.map(({ at }) => at).sort())
        for (const who of writers) {
          expect(all.filter(({ actor }) => actor === who).map(({ data }) => Number((data as { name: string }).name))).toEqual(
            Array.from({ length: 100 }, (_, index) => index)
          )
        }
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.live("that send messages at once lose nothing", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const processes = yield* Processes
      const writers = ["a", "b", "c"]
      const ends = yield* Effect.forEach(writers, (who) => processes.run(process.execPath, [programs, "send", root, who, "50"]), {
        concurrency: "unbounded"
      })
      expect(ends).toEqual(writers.map(() => ({ exitCode: 0, stdout: ".".repeat(50), stderr: "" })))
      yield* Effect.gen(function*() {
        const store = yield* Store
        expect((yield* store.row("bus_cursor", {}))?.position).toBe(150)
        expect(yield* events).toHaveLength(150)
        const sent = yield* store.rows("outbox")
        const texts = yield* Effect.forEach(sent, (row) => store.readText({ path: row.body_path, sha256: row.body_sha256 }))
        expect(texts.sort()).toEqual(writers.flatMap((who) => Array.from({ length: 50 }, (_, index) => `${who} ${index}`)).sort())
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.live("one of them killed in the middle leaves whole transactions, and the others go on", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const processes = yield* Processes
      const killed = yield* processes.start(process.execPath, [programs, "count", root, "a", "1000000"])
      const other = yield* Effect.forkChild(processes.run(process.execPath, [programs, "count", root, "b", "50"]))
      // It has written, and it is writing
      yield* killed.stdout.pipe(Stream.take(5), Stream.runDrain)
      process.kill(killed.pid, "SIGKILL")
      yield* killed.exitCode
      expect(yield* Fiber.join(other)).toMatchObject({ exitCode: 0 })
      yield* Effect.gen(function*() {
        const all = yield* events
        expect((yield* (yield* Store).row("bus_cursor", {}))?.position).toBe(all.length)
        expect(all.filter(({ actor }) => actor === "b")).toHaveLength(50)
        expect(all.filter(({ actor }) => actor === "a").length).toBeGreaterThan(0)
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.live("one killed while it sends leaves the text of every message that it sent", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const killed = yield* (yield* Processes).start(process.execPath, [programs, "send", root, "a", "1000000"])
      yield* killed.stdout.pipe(Stream.take(5), Stream.runDrain)
      process.kill(killed.pid, "SIGKILL")
      yield* killed.exitCode
      yield* Effect.gen(function*() {
        const store = yield* Store
        const sent = yield* store.rows("outbox")
        expect(sent.length).toBeGreaterThan(0)
        const texts = yield* Effect.forEach(sent, (row) => store.readText({ path: row.body_path, sha256: row.body_sha256 }))
        expect(new Set(texts)).toEqual(new Set(sent.map((_, index) => `a ${index}`)))
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.live("that do the same call do it once", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const processes = yield* Processes
      const ends = yield* Effect.forEach(["a", "b", "c"], (who) => processes.run(process.execPath, [programs, "keep", root, id(1), who]), {
        concurrency: "unbounded"
      })
      expect(ends.map(({ stdout }) => stdout).sort()).toEqual(["AlreadyKept", "AlreadyKept", "first"])
      expect(yield* Effect.provide(events, storeIn(root))).toHaveLength(1)
    }).pipe(Effect.provide(system)))
})

describe("two connections in one process", () => {
  // SQLite waits for the other one without giving back the thread, so the other one could not go on and end
  const both = Effect.gen(function*() {
    const stores = yield* Stores
    const folder = join(yield* newRoot, "project")
    const [one, two] = yield* Effect.all([stores.open(folder), stores.open(folder)], { concurrency: 2 })
    expect(one).not.toBe(two)
    return [one, two] as const
  })

  /** The store is of another one until the first try gave up: SQLite kept the thread while it waited. */
  const whileLocked = <A, E, R>(root: string, work: Effect.Effect<A, E, R>) => {
    const other = new DatabaseSync(databaseOf(root))
    other.exec("pragma journal_mode = wal; begin immediate")
    const millisOfOneTurn = Effect.map(Effect.timed(Effect.sleep("1 millis")), ([lasted]) => Duration.toMillis(lasted))
    const free = Effect.andThen(Effect.repeat(millisOfOneTurn, { until: (millis) => millis > 1000 }), Effect.sync(() => other.close()))
    return Effect.map(Effect.all([work, free], { concurrency: 2 }), ([done]) => done)
  }

  it.live("write after more than the two seconds that SQLite waits", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* Effect.gen(function*() {
        const store = yield* Store
        expect(yield* whileLocked(root, store.transaction((tx) => tx.event(started("bus"))))).toBe(1)
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.live("open a new store after more than the two seconds that SQLite waits", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* (yield* Files).makeFolder(join(databaseOf(root), ".."))
      expect(yield* whileLocked(root, Effect.provide(events, storeIn(root)))).toEqual([])
    }).pipe(Effect.provide(system)))

  it.live("write while the other one sends", () =>
    Effect.gen(function*() {
      const [one, two] = yield* both
      yield* Effect.all([one.transaction((tx) => tx.send(question("why?"))), two.transaction((tx) => tx.event(started("bus")))], { concurrency: 2 })
      expect((yield* two.rows("event", {}, { order: ["kind"] })).map(({ kind }) => kind)).toEqual(["question", "service.started"])
    }).pipe(Effect.scoped, Effect.provide(layerStores), Effect.provide(system)))

  it.live("do not get the thread in the middle of a long transaction", () =>
    Effect.gen(function*() {
      const [one, two] = yield* both
      let turns = 0
      yield* Effect.forkChild(Effect.forever(Effect.andThen(Effect.yieldNow, Effect.sync(() => void turns++))), { startImmediately: true })
      const many = Array.from({ length: 1000 }, (_, index) => String(index))
      const [before, after] = yield* one.transaction((tx) =>
        Effect.gen(function*() {
          const at = turns
          yield* Effect.forEach(many, (name) => tx.event(started(name)))
          return [at, turns]
        }))
      expect(after).toBe(before)
      expect(yield* two.rows("event")).toHaveLength(1000)
    }).pipe(Effect.scoped, Effect.provide(layerStores), Effect.provide(system)))
})

describe("the text of a message", () => {
  const database = <A>(root: string, use: (db: DatabaseSync) => A) =>
    Effect.acquireUseRelease(
      Effect.sync(() => new DatabaseSync(databaseOf(root), { timeout: 0 })),
      (db) => Effect.sync(() => use(db)),
      (db) => Effect.sync(() => db.close())
    )
  const unwritten = (root: string) => database(root, (db) => db.prepare("select text from unwritten_text").all())
  const textOf = Effect.gen(function*() {
    const store = yield* Store
    const { body_path: path, body_sha256 } = (yield* store.row("outbox", {}))!
    return { path, text: yield* store.readText({ path, sha256: body_sha256 }) }
  })
  const ask = Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(question("why?"))))
  /** The store with files that cannot be written, or that do something before. */
  const withWrite = (root: string, before: Effect.Effect<void, FileFailed>) =>
    layerStore.pipe(
      Layer.provide(placeIn(root)),
      Layer.provide(Layer.effect(Files, Effect.map(Files, (files) => ({
        ...files,
        write: (...all: Parameters<typeof files.write>) => Effect.andThen(before, files.write(...all))
      }))))
    )

  it.live("may be the one of two messages of one transaction", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.transaction((tx) => Effect.andThen(tx.send(question("why?")), tx.send(question("why?"))))
      expect(yield* store.rows("outbox")).toHaveLength(2)
      expect((yield* textOf).text).toBe("why?")
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))

  it.live("goes to its file when the store is free again", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      let wrote = 0
      const another = database(root, (db) => {
        db.exec("begin immediate; rollback")
        wrote++
      })
      yield* Effect.provide(ask, withWrite(root, another))
      expect(wrote).toBe(1)
      expect(yield* unwritten(root)).toEqual([])
      expect(yield* Effect.provide(textOf, storeIn(root))).toMatchObject({ text: "why?" })
    }).pipe(Effect.provide(system)))

  it.live("is not lost when its file was not written: it is read from the store, and the next one that opens it writes the file", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const files = yield* Files
      const full = Effect.fail(new FileFailed({ path: "x", reason: "Other", why: "the disk is full" }))
      const { path } = yield* Effect.gen(function*() {
        yield* ask
        return yield* textOf.pipe(Effect.tap(({ text }) => Effect.sync(() => expect(text).toBe("why?"))))
      }).pipe(Effect.provide(withWrite(root, full)))
      const file = join(root, "project", ".mstack", "state", path)
      expect(yield* files.readIfThere(file)).toBeUndefined()
      expect(yield* unwritten(root)).toEqual([{ text: "why?" }])
      yield* Effect.provide(events, storeIn(root))
      expect(yield* files.read(file)).toBe("why?")
      expect(yield* unwritten(root)).toEqual([])
    }).pipe(Effect.provide(system)))
})

describe("opening", () => {
  it.live("makes the folder and the file for this user only", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* Effect.gen(function*() {
        const store = yield* Store
        const kept = yield* store.keepText("a report")
        const state = join(root, "project", ".mstack", "state")
        for (const [path, mode] of [[state, 0o700], [databaseOf(root), 0o600], [join(state, kept.path), 0o600]] as const) {
          expect(statSync(path).mode & 0o777).toBe(mode)
        }
      }).pipe(Effect.provide(storeIn(root)))
      yield* Effect.gen(function*() {
        yield* (yield* MachineStore).transaction((tx) => tx.insert("lease", { name: "a", holder: "a", expires_at: tx.at }))
        expect(statSync(join(root, "home", ".mstack", "machine.db")).mode & 0o777).toBe(0o600)
      }).pipe(Effect.provide(machineIn(root)))
      expect(yield* Effect.provide(Effect.flatMap(MachineStore, (store) => store.rows("lease")), machineIn(root))).toHaveLength(1)
    }).pipe(Effect.provide(system)))

  it.live("a key that somebody tried to send is not left on the disk", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const files = yield* Files
      const text = `use sk-ant-api03-${"a1B2".repeat(12)}`
      yield* Effect.gen(function*() {
        expect(yield* Effect.flip((yield* Store).transaction((tx) => tx.send(question(text))))).toMatchObject({ rule: "no-key" })
      }).pipe(Effect.provide(storeIn(root)))
      expect((yield* files.list(join(root, "project", ".mstack", "state"))).filter((name) => !name.startsWith("state.db"))).toEqual([])
    }).pipe(Effect.provide(system)))

  it.live("a folder that is not a project is refused, and nothing is made in it", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const files = yield* Files
      yield* files.remove(join(root, "project", "mstack.yaml"))
      expect(yield* Effect.flip(Effect.provide(events, storeIn(root)))).toMatchObject({
        _tag: "Unavailable",
        says: expect.stringContaining("mstack init")
      })
      expect(yield* files.list(join(root, "project"))).toEqual([])
    }).pipe(Effect.provide(system)))

  it.live("the store of a project that runs on a server is not looked for here", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const layer = layerStore.pipe(Layer.provide(placeIn(root, "build-server")))
      expect(yield* Effect.flip(Effect.provide(events, layer))).toMatchObject({ _tag: "Unavailable", needs: "build-server" })
    }).pipe(Effect.provide(system)))

  it.live("a store of a newer mstack is refused and not touched", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* Effect.provide(events, storeIn(root))
      const newer = new DatabaseSync(databaseOf(root))
      newer.exec("pragma user_version = 99")
      newer.close()
      expect(yield* Effect.flip(Effect.provide(events, storeIn(root)))).toMatchObject({
        _tag: "Unavailable",
        says: expect.stringContaining("version 99")
      })
    }).pipe(Effect.provide(system)))

  it.live("a file that is not a store is refused and stays as it was", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      const files = yield* Files
      yield* files.write(databaseOf(root), "not a store".repeat(100))
      expect(yield* Effect.flip(Effect.provide(events, storeIn(root)))).toMatchObject({
        _tag: "Unavailable",
        needs: databaseOf(root),
        says: "file is not a database"
      })
      expect(yield* files.read(databaseOf(root))).toBe("not a store".repeat(100))
    }).pipe(Effect.provide(system)))

  it.live("the stores of two projects are apart", () =>
    Effect.gen(function*() {
      const roots = [yield* newRoot, yield* newRoot]
      const stores = yield* Stores
      const [one, two] = yield* Effect.forEach(roots, (root) => stores.open(join(root, "project")))
      yield* one!.transaction((tx) => tx.event(started("bus")))
      expect(yield* two!.rows("event")).toEqual([])
      expect((yield* Effect.flip(one!.transaction(() => two!.transaction(() => Effect.void))))._tag).toBe("Unavailable")
      expect(yield* one!.rows("event")).toHaveLength(1)
    }).pipe(Effect.scoped, Effect.provide(layerStores), Effect.provide(system)))

  it.effect("removes the calls of more than 30 days, in the two stores", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* setClock()
      const call = {
        program: "open", version: Version.make("2.0.0"), input_hash: sha256("x"), exit_code: 0, seconds: 1, failure: null, output: null
      } as const
      const hours = { 1: "2026-11-23T11:59:59.999Z", 2: "2026-11-23T12:00:00.000Z", 3: someDay }
      for (const { layer, store } of [
        { store: Store as unknown as typeof MachineStore, layer: storeIn(root) as unknown as ReturnType<typeof machineIn> },
        { store: MachineStore, layer: machineIn(root) }
      ]) {
        yield* Effect.flatMap(store, (its) =>
          its.transaction((tx) =>
            Effect.forEach(Object.entries(hours), ([digit, at]) =>
              tx.insert("call", { ...call, request_id: id(Number(digit)), at: Time.make(at) })))).pipe(Effect.provide(layer))
        const left = Effect.flatMap(store, (its) => its.rows("call", {}, { order: ["at"] }))
        expect((yield* Effect.provide(left, layer)).map(({ request_id }) => request_id)).toEqual([id(2), id(3)])
      }
    }).pipe(Effect.provide(system)))
})

describe("waiting", () => {
  it.effect("ends with what another program wrote", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* Effect.gen(function*() {
        const store = yield* Store
        const looked = yield* Deferred.make<void>()
        const waiting = yield* store.waitFor(Effect.tap(store.row("event", { subject: "bus" }), () => Deferred.succeed(looked, undefined)))
          .pipe(Effect.forkChild({ startImmediately: true }))
        yield* Deferred.await(looked)
        const other = (name: string) =>
          Effect.flatMap(Store, (its) => its.transaction((tx) => tx.event(started(name)))).pipe(asAnother(root))
        yield* other("dsh")
        yield* TestClock.adjust("250 millis")
        expect(waiting.pollUnsafe()).toBeUndefined()
        yield* other("bus")
        yield* TestClock.adjust("250 millis")
        expect(yield* Fiber.join(waiting)).toMatchObject({ seq: 2 })
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.effect("gives one change now, and one after each that somebody makes", () =>
    Effect.gen(function*() {
      const store = yield* Store
      let given = 0
      yield* store.changes.pipe(Stream.runForEach(() => Effect.sync(() => void given++)), Effect.forkChild({ startImmediately: true }))
      yield* TestClock.adjust("1 second")
      expect(given).toBe(1)
      for (const count of [2, 3]) {
        yield* store.transaction((tx) => tx.event(started("bus")))
        yield* TestClock.adjust("1 second")
        expect(given).toBe(count)
      }
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))

  it.live("inside a transaction is refused, also for a file, a copy or another store", () =>
    Effect.gen(function*() {
      const root = yield* newRoot
      yield* Effect.gen(function*() {
        const store = yield* Store
        const kept = yield* store.keepText("a report")
        const waits: ReadonlyArray<Effect.Effect<unknown, { readonly message: string }, Scope.Scope>> = [
          store.waitFor(Effect.undefined),
          Stream.runDrain(store.changes),
          store.keepText("a report"),
          store.readText(kept),
          store.backup(join(root, "copy.db")),
          Effect.flatMap(Stores, (stores) => stores.open(join(root, "project"))).pipe(Effect.provide(layerStores), Effect.provide(layerFiles))
        ]
        for (const one of waits) {
          expect((yield* Effect.flip(store.transaction(() => Effect.scoped(one)))).message).toContain("inside a transaction")
        }
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))
})

describe("a lease", () => {
  it.effect("is of one program at a time while it renews it, and free when its scope closes", () =>
    Effect.gen(function*() {
      yield* setClock()
      const root = yield* newRoot
      const take = Effect.scoped(Effect.flatMap(Store, (store) => store.lease("merge", "30 seconds")))
      const other = asAnother(root)(take)
      yield* Effect.gen(function*() {
        yield* Effect.scoped(Effect.gen(function*() {
          yield* (yield* Store).lease("merge", "30 seconds")
          yield* pass("5 minutes")
          expect(yield* Effect.flip(other)).toMatchObject({ _tag: "LeaseTaken", name: "merge", until: "2026-12-23T12:05:30.000Z" })
        }))
        yield* other
        expect(yield* (yield* Store).rows("lease")).toEqual([])
      }).pipe(Effect.provide(storeIn(root)))
    }).pipe(Effect.provide(system)))

  it.effect("of a program that was killed is free at once, and of one that is there it is not", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { pid } = spawnSync("true")
      const of = (holder: string) => store.transaction((tx) => tx.put("lease", { name: "merge", holder, expires_at: Time.make("2026-12-23T12:00:10.000Z") }))
      const take = Effect.scoped(store.lease("merge", "30 seconds"))
      yield* of(`${process.ppid}/its`)
      expect((yield* Effect.flip(take))._tag).toBe("LeaseTaken")
      yield* of(`${pid}/its`)
      yield* take
      expect(yield* store.rows("lease")).toEqual([])
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))

  it.effect("of who cannot be told is free when it expires", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) => tx.insert("lease", { name: "merge", holder: "dead", expires_at: Time.make("2026-12-23T12:00:10.000Z") }))
      const take = Effect.scoped(store.lease("merge", "30 seconds"))
      expect((yield* Effect.flip(take))._tag).toBe("LeaseTaken")
      yield* pass("10 seconds")
      yield* take
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))

  it.effect("that another one took is not taken back, nor let go by who lost it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* Effect.scoped(Effect.gen(function*() {
        yield* store.lease("merge", "30 seconds")
        yield* store.transaction((tx) => tx.update("lease", { name: "merge" }, { holder: "other", expires_at: Time.make("2026-12-23T12:00:15.000Z") }))
        yield* pass("1 minute")
      }))
      expect(yield* store.rows("lease")).toMatchObject([{ holder: "other" }])
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))
})

describe("a lease that was lost", () => {
  it.effect("is not taken back when the other one let it go, and it is said once", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const said: Array<unknown> = []
      yield* Effect.scoped(Effect.gen(function*() {
        yield* store.lease("merge", "30 seconds")
        yield* store.transaction((tx) => tx.remove("lease", { name: "merge" }))
        yield* pass("1 minute")
        expect(yield* store.rows("lease")).toEqual([])
      })).pipe(Effect.provide(Logger.layer([Logger.make(({ message }) => void said.push(message))])))
      expect(said.flat()).toEqual([expect.stringContaining("the lease `merge` was lost")])
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))
})

describe("each night", () => {
  it.effect("keeps the project's number of complete copies after the new one is made", () =>
    Effect.gen(function*() {
      yield* setClock()
      const root = yield* newRoot
      const files = yield* Files
      const records = layerRecords({ mstackYaml: { settings: { kept: { copies: 8 } } } })
      yield* Effect.gen(function*() {
        for (let night = 0; night < 9; night++) {
          yield* copyOfTheNight
          yield* pass("1 day")
        }
      }).pipe(Effect.provide(Layer.merge(storeIn(root), records)))
      expect(yield* files.list(join(root, "project", ".mstack", "state", "copies"))).toEqual([24, 25, 26, 27, 28, 29, 30, 31].map((day) => `2026-12-${day}.db`))
    }).pipe(Effect.provide(system)))

  it.effect("a copy is made, whole, and seven are kept", () =>
    Effect.gen(function*() {
      yield* setClock()
      const root = yield* newRoot
      const files = yield* Files
      const copies = join(root, "project", ".mstack", "state", "copies")
      yield* files.write(join(copies, "2026-12-22.db.half.tmp"), "half")
      yield* Effect.gen(function*() {
        const store = yield* Store
        for (let night = 0; night < 9; night++) {
          yield* store.transaction((tx) => tx.event(started(String(night))))
          yield* copyOfTheNight
          yield* pass("1 day")
        }
      }).pipe(Effect.provide(storeIn(root)))
      expect(yield* files.list(copies)).toEqual([25, 26, 27, 28, 29, 30, 31].map((day) => `2026-12-${day}.db`))
      const last = new DatabaseSync(join(copies, "2026-12-31.db"), { readOnly: true })
      expect(last.prepare("select count(*) as count from event").get()).toEqual({ count: 9 })
      last.close()
    }).pipe(Effect.provide(system)))
})

describe("after dsh ended", () => {
  it.effect("the checks that ran are interrupted and the sessions in a turn are cut, once", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const key = TreeKey.make(sha256("tree"))
      const check = { tree_key: key, suite: "quick", asked_by: Address.make("line-cto/web"), exit_code: null, log_path: null, seconds: null, ended_at: null } as const
      const session = {
        role: "writer", change: null, account: AccountId.make("one"), model: "m", effort: "high", workspace: "w", wanted: "run", dsh_session: null,
        brief_path: null, brief_sha256: null, turn: 1, tokens: 0, last_seen_at: null, end_reason: null
      } as const
      const states = ["busy", "waiting", "idle", "ended"] as const
      yield* store.transaction((tx) =>
        Effect.andThen(
          Effect.forEach(["passed", "running"] as const, (state, index) =>
            tx.insert("check_result", { ...check, attempt: index + 1, state, started_at: tx.at })),
          Effect.forEach(states, (state, index) =>
            tx.insert("session", { ...session, id: id(index), address: Address.make(`writer/${state}`), state }))
        )
      )
      yield* pass("1 minute")
      yield* markWhatWasCut
      expect((yield* store.rows("check_result", {}, { order: ["attempt"] })).map(({ ended_at, state }) => [state, ended_at])).toEqual([
        ["passed", null],
        ["interrupted", "2026-12-23T12:01:00.000Z"]
      ])
      expect((yield* store.rows("session", {}, { order: ["id"] })).map(({ end_reason, state }) => [state, end_reason])).toEqual([
        ["idle", "cut"], ["idle", "cut"], ["idle", null], ["ended", null]
      ])
      const written = yield* store.rows("event", {}, { order: ["seq"] })
      expect(written.map(({ kind }) => kind)).toEqual(["check.ended", "session.cut", "session.cut"])
      expect(written[0]?.data).toMatchObject({ state: "interrupted", attempt: 2, seconds: 60 })
      expect(yield* markWhatWasCut).toEqual({ checks: [], sessions: [] })
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newRoot, storeIn))), Effect.provide(system)))
})
