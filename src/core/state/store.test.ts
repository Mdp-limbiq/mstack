import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Result, Stream } from "effect"
import type { Scope } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { layerMachineStore as machineInMemory, layerStore as storeInMemory, layerStores as storesInMemory } from "../../../test/support/store.ts"
import { layer as layerFiles } from "../../platform/files.ts"
import { Address } from "../schema/address.ts"
import { sha256 } from "../schema/hash.ts"
import { ChangeName, Commit, ProjectName, Time, Uuid } from "../schema/ids.ts"
import { Version } from "../schema/telemetry.ts"
import { MachineStore, Store, Stores } from "../services/store.ts"
import type { NewMessage } from "../services/store.ts"
import { machineIn, newRoot, storeIn } from "./fixtures/project.ts"
import { layerStores } from "./index.ts"

// What the two of src/core/services/store.ts do, in a file and in memory: the pieces are written against the second one.

const inFile = {
  project: Layer.unwrap(Effect.map(newRoot, storeIn)).pipe(Layer.provide(layerFiles)),
  machine: Layer.unwrap(Effect.map(newRoot, machineIn)).pipe(Layer.provide(layerFiles))
}
const writer = Address.make("writer/late")
const cto = Address.make("line-cto/web")
const late = ChangeName.make("late")
const id = (digit: number) => Uuid.make(`00000000-0000-4000-8000-00000000000${digit}`)
const later = Time.make("2027-01-01T00:00:00.000Z")

const directed = (text: string, more: Partial<NewMessage> = {}) =>
  ({ kind: "change.directed", from: cto, to: writer, subject: "late", change: late, body: { text }, ...more }) as NewMessage
const send = (message: NewMessage) => Effect.flatMap(Store, (store) => store.transaction((tx) => tx.send(message)))
const started = (name: string) => ({ actor: "supervise", kind: "service.started", subject: name, data: { name } }) as const
const call = {
  request_id: id(1),
  program: "open",
  version: Version.make("2.0.0"),
  input_hash: sha256("x"),
  exit_code: 0 as const,
  seconds: 1,
  failure: null
}

interface Both {
  readonly where: string
  readonly project: Layer.Layer<Store, unknown>
  readonly machine: Layer.Layer<MachineStore, unknown>
  readonly stores: Layer.Layer<Stores>
}
describe.each<Both>([
  { where: "in a file", ...inFile, stores: Layer.provide(layerStores, layerFiles) },
  { where: "in memory", project: storeInMemory, machine: machineInMemory, stores: storesInMemory }
])("a store $where", ({ machine, project, stores }) => {
  it.live("writes all of a transaction or nothing, when it fails, breaks or is interrupted", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const broken = <A, E>(end: Effect.Effect<A, E>) => store.transaction((tx) => Effect.andThen(tx.event(started("dsh")), end))
      expect(yield* Effect.flip(broken(Effect.fail("no" as const)))).toBe("no")
      yield* Effect.exit(broken(Effect.die("no")))
      const waiting = yield* Effect.forkChild(broken(Effect.never), { startImmediately: true })
      yield* Fiber.interrupt(waiting)
      expect(yield* store.rows("event")).toEqual([])
      expect(yield* store.transaction((tx) => tx.event(started("bus")))).toBe(1)
      expect(yield* store.rows("event")).toMatchObject([{ seq: 1, subject: "bus", data: { name: "bus" } }])
    }).pipe(Effect.provide(project)))

  it.live("refuses a transaction inside another one", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const nested = store.transaction((tx) => Effect.andThen(tx.event(started("bus")), store.transaction(() => Effect.void)))
      expect((yield* Effect.flip(nested))._tag).toBe("Unavailable")
      expect(yield* store.rows("event")).toEqual([])
    }).pipe(Effect.provide(project)))

  it.live("finds, orders, changes and removes rows", () =>
    Effect.gen(function*() {
      const store = yield* MachineStore
      yield* store.transaction((tx) =>
        Effect.forEach(["a", "b", "c"], (holder, index) => tx.insert("lease", { name: `lease-${index}`, holder, expires_at: tx.at })))
      const holders = (where: object, choose = {}) =>
        Effect.map(store.rows("lease", where, choose), (rows) => rows.map(({ holder }) => holder))
      expect(yield* holders({ holder: { in: ["a", "c"] } }, { order: ["-name"] })).toEqual(["c", "a"])
      expect(yield* holders({ holder: { in: [] } })).toEqual([])
      expect(yield* holders({ holder: { not: "a" } }, { order: ["name"], limit: 1 })).toEqual(["b"])
      expect(yield* holders({ name: { after: "lease-0" } }, { order: ["name"] })).toEqual(["b", "c"])
      expect(yield* holders({ name: { before: "lease-1" } })).toEqual(["a"])
      expect(yield* store.row("lease", { name: "lease-9" })).toBeUndefined()
      expect(yield* store.transaction((tx) => tx.update("lease", { holder: "a" }, { holder: "z" }))).toBe(1)
      expect(yield* store.transaction((tx) => tx.remove("lease", { holder: { not: "z" } }))).toBe(2)
      expect(yield* holders({})).toEqual(["z"])
      const again = store.transaction((tx) => tx.insert("lease", { name: "lease-0", holder: "y", expires_at: tx.at }))
      expect((yield* Effect.flip(again))._tag).toBe("Unavailable")
    }).pipe(Effect.provide(machine)))

  it.live("takes the columns that are words of SQL, the lists, the yes and no, and what is null", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const said = { change: late, submission: null, text_path: "x", text_sha256: sha256("x"), by: cto }
      const commit = Commit.make("abcdef1")
      yield* store.transaction((tx) =>
        Effect.all([
          tx.insert("direction", { ...said, to: "writer", one_more: false, at: tx.at }),
          tx.insert("direction", { ...said, to: "reviewer", submission: 2, one_more: false, at: later }),
          tx.put("approval", { change: late, commit, by: cto, at: later }),
          tx.put("approval", { change: late, commit, by: cto, at: tx.at })
        ])
      )
      const to = (where: object) => Effect.map(store.rows("direction", where, { order: ["to"] }), (rows) => rows.map((row) => row.to))
      expect(yield* to({ to: "writer", by: cto })).toEqual(["writer"])
      expect(yield* to({ by: cto, to: "reviewer" })).toEqual(["reviewer"])
      expect(yield* to({ submission: null })).toEqual(["writer"])
      expect(yield* to({ submission: { not: null } })).toEqual(["reviewer"])
      const approvals = yield* store.rows("approval", { commit: { in: [commit] } })
      expect(approvals).toHaveLength(1)
      expect(approvals[0]!.at).not.toBe(later)
    }).pipe(Effect.provide(project)))

  it.live("has one cursor, also when the log is another", () =>
    Effect.gen(function*() {
      const store = yield* Store
      for (const generation of ["a", "a", "b"]) {
        yield* store.transaction((tx) => tx.put("bus_cursor", { generation, position: 1 }))
      }
      expect(yield* store.rows("bus_cursor")).toEqual([{ generation: "b", position: 1 }])
    }).pipe(Effect.provide(project)))

  it.live("sends a message with its event, once for each id, and refuses what may not travel", () =>
    Effect.gen(function*() {
      const store = yield* Store
      expect(yield* send(directed("go on", { id: id(1) }))).toBe(id(1))
      yield* send(directed("go on", { id: id(1) }))
      const [row, ...others] = yield* store.rows("outbox")
      expect(others).toEqual([])
      expect(row).toMatchObject({ channel: "change/late", wakes: "yes", posted_at: null, bus_id: null })
      expect(yield* store.readText({ path: row!.body_path, sha256: row!.body_sha256 })).toBe("go on")
      expect((yield* Effect.flip(store.readText({ path: row!.body_path, sha256: sha256("other") })))._tag).toBe("Unavailable")
      expect((yield* Effect.flip(store.readText({ path: "texts/none", sha256: sha256("x") })))._tag).toBe("FileFailed")
      expect((yield* store.rows("event")).map(({ actor, data, kind }) => [actor, kind, data])).toEqual([
        [cto, "change.directed", { message: id(1) }]
      ])
      expect(yield* Effect.flip(send(directed("x", { from: writer, to: cto })))).toMatchObject({ rule: "message-route" })
      expect(yield* Effect.flip(send(directed("x".repeat(8001))))).toMatchObject({ rule: "message-too-long" })
      const key = `sk-ant-api03-${"a1B2".repeat(12)}`
      expect(yield* Effect.flip(send(directed(`use ${key}`)))).toMatchObject({ rule: "no-key" })
      expect(yield* store.rows("outbox")).toHaveLength(1)
      expect(yield* store.rows("event")).toHaveLength(1)
    }).pipe(Effect.provide(project)))

  it.live("puts a message in the channel of its change, of the project or of the owner", () =>
    Effect.gen(function*() {
      const ask = { kind: "question", subject: "late", body: { text: "why?" } }
      yield* send({ ...ask, from: cto, to: Address.make("general-cto"), id: id(1) } as NewMessage)
      yield* send({ ...ask, from: "controller", to: Address.make("general-cto"), id: id(2) } as NewMessage)
      const rows = yield* (yield* Store).rows("outbox", {}, { order: ["message"] })
      expect(rows.map(({ channel }) => channel)).toEqual(["project", "owner"])
    }).pipe(Effect.provide(project)))

  it.live("keeps the first result of a call, and undoes what the second one did", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const work = (name: string, output: string | null) =>
        Effect.result(store.transaction((tx) => Effect.andThen(tx.event(started(name)), tx.keepCall({ ...call, output }))))
      // One that ended with no result to repeat is not one that was done
      yield* work("nothing", null)
      const done = yield* Effect.all([work("a", "[1]"), work("b", "[2]")], { concurrency: 2 })
      expect(done.flatMap((one) => Result.isFailure(one) ? [one.failure] : [])).toMatchObject([{ _tag: "AlreadyKept", request_id: id(1) }])
      expect(yield* store.rows("event")).toHaveLength(2)
      expect(yield* store.rows("call")).toHaveLength(1)
    }).pipe(Effect.provide(project)))

  it.live("closes an intent", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const made = yield* store.transaction((tx) => tx.intend({ kind: "open", subject: "late", data: { base: "abc" } }))
      expect(yield* store.rows("intent", { done_at: null })).toMatchObject([{ id: made, kind: "open", data: { base: "abc" } }])
      yield* store.transaction((tx) => tx.settle(made))
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
    }).pipe(Effect.provide(project)))

  it.live("keeps the hour in which an intent was closed, and says when there is no such intent", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const made = yield* store.transaction((tx) => tx.intend({ kind: "open", subject: "late", data: null, id: id(3) }))
      yield* store.transaction((tx) => tx.settle(made))
      const [first] = yield* store.rows("intent")
      expect(first?.done_at).toMatch(/Z$/)
      yield* store.transaction((tx) => tx.settle(made))
      expect(yield* store.rows("intent")).toEqual([first])
      expect(yield* Effect.flip(store.transaction((tx) => tx.settle(id(4))))).toMatchObject({ _tag: "Unavailable" })
    }).pipe(Effect.provide(project)))

  it.live("writes every hour with three decimals, and compares it so", () =>
    Effect.gen(function*() {
      const store = yield* MachineStore
      const at = Time.make("2026-12-23T10:00:00Z")
      yield* store.transaction((tx) => tx.insert("lease", { name: "a", holder: "a", expires_at: at }))
      expect((yield* store.rows("lease", { expires_at: at }))[0]?.expires_at).toBe("2026-12-23T10:00:00.000Z")
      expect(yield* store.rows("lease", { expires_at: { before: at } })).toEqual([])
      expect(yield* store.rows("lease", { expires_at: { before: Time.make("2026-12-23T10:00:00.5Z") } })).toHaveLength(1)
    }).pipe(Effect.provide(machine)))

  it.live("puts a row only in the place of the one with its key, and not of the one that has its ports", () =>
    Effect.gen(function*() {
      const store = yield* MachineStore
      const slot = { project: ProjectName.make("facturas"), purpose: "check", weight: 1, port_base: 41000, pid: 1, pid_started_at: "x" } as const
      yield* store.transaction((tx) => tx.insert("slot", { ...slot, id: id(1), at: tx.at }))
      expect(yield* Effect.flip(store.transaction((tx) => tx.put("slot", { ...slot, id: id(2), at: tx.at })))).toMatchObject({
        says: expect.stringContaining("slot.port_base")
      })
      yield* store.transaction((tx) => tx.put("slot", { ...slot, id: id(1), weight: 2, at: tx.at }))
      expect(yield* store.rows("slot")).toMatchObject([{ id: id(1), weight: 2 }])
    }).pipe(Effect.provide(machine)))

  it.live("only adds events", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.transaction((tx) => tx.event(started("bus")))
      const [row] = yield* store.rows("event")
      for (
        const change of [
          store.transaction((tx) => tx.update("event", { seq: 1 }, { subject: "dsh" })),
          store.transaction((tx) => tx.remove("event", {})),
          store.transaction((tx) => tx.put("event", { ...row!, subject: "dsh" }))
        ]
      ) expect(yield* Effect.flip(change)).toMatchObject({ says: "`event` is only added to" })
      expect(yield* store.rows("event")).toEqual([row])
    }).pipe(Effect.provide(project)))

  it.live("refuses an event whose data is not of its kind, and a word that is not of the column", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const wrong = [
        store.transaction((tx) => tx.event({ ...started("bus"), data: { nam: "bus" } } as never)),
        store.transaction((tx) => tx.insert("intent", { id: id(1), kind: "close", subject: "x", data: null, at: tx.at, done_at: null } as never))
      ]
      for (const one of wrong) expect((yield* Effect.flip(one))._tag).toBe("Unavailable")
      expect(yield* store.rows("event")).toEqual([])
    }).pipe(Effect.provide(project)))

  it.live("removes nothing when a condition has no value, or a column that is not there", () =>
    Effect.gen(function*() {
      const store = yield* MachineStore
      yield* store.transaction((tx) => tx.insert("lease", { name: "a", holder: "a", expires_at: tx.at }))
      for (const where of [{ name: undefined }, { nam: "a" }]) {
        expect((yield* Effect.flip(store.transaction((tx) => tx.remove("lease", where as never))))._tag).toBe("Unavailable")
      }
      const { holder: _, ...rest } = (yield* store.row("lease", {}))!
      expect(yield* Effect.flip(store.transaction((tx) => tx.put("lease", rest as never)))).toMatchObject({
        says: "a row of `lease` has no holder"
      })
      expect(yield* store.rows("lease")).toHaveLength(1)
    }).pipe(Effect.provide(machine)))

  it.live("finds a null that is in a list", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* store.transaction((tx) =>
        Effect.forEach([null, "[1]", "[2]"], (output, index) => tx.insert("call", { ...call, request_id: id(index + 1), output, at: tx.at })))
      expect(yield* store.rows("call", { output: { in: [null, "[1]"] } })).toHaveLength(2)
      expect(yield* store.rows("call", { output: { in: [null] } })).toHaveLength(1)
    }).pipe(Effect.provide(project)))

  it.live("does not wait inside a transaction, for a change, a text, a copy or another store", () =>
    Effect.gen(function*() {
      const store = yield* Store
      const kept = yield* store.keepText("a report")
      expect(yield* store.readText(kept)).toBe("a report")
      const waits: ReadonlyArray<Effect.Effect<unknown, { readonly message: string }, Scope.Scope>> = [
        store.waitFor(Effect.undefined),
        Stream.runDrain(store.changes),
        store.keepText("a report"),
        store.readText(kept),
        store.backup("/nowhere/copy.db"),
        Effect.flatMap(Stores, (its) => its.open("/nowhere")).pipe(Effect.provide(stores))
      ]
      for (const one of waits) {
        expect((yield* Effect.flip(store.transaction(() => Effect.scoped(one)))).message).toContain("inside a transaction")
      }
      // The one of the transaction is for what `announce` quotes
      expect(yield* store.transaction((tx) => tx.readText(kept))).toBe("a report")
    }).pipe(Effect.provide(project)))

  it.live("tells who holds a lease that another one took it", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* Effect.scoped(Effect.gen(function*() {
        const { lost } = yield* store.lease("merge", "30 seconds")
        // What others write is not that it was lost
        yield* store.transaction((tx) => tx.event(started("bus")))
        expect(yield* Effect.raceFirst(lost, store.waitFor(store.row("event", { subject: "bus" })))).toMatchObject({ seq: 1 })
        const losing = yield* Effect.forkChild(Effect.flip(lost), { startImmediately: true })
        yield* store.transaction((tx) => tx.update("lease", { name: "merge" }, { holder: "other", expires_at: later }))
        expect(yield* Fiber.join(losing)).toMatchObject({ _tag: "LeaseTaken", name: "merge", holder: "other", until: later })
      }))
      expect(yield* store.rows("lease")).toMatchObject([{ holder: "other" }])
    }).pipe(Effect.provide(project)))

  it.effect("tells it also when the other one let it go, and does not take it back", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* Effect.scoped(Effect.gen(function*() {
        const { lost } = yield* store.lease("merge", "30 seconds")
        yield* store.transaction((tx) => tx.remove("lease", { name: "merge" }))
        yield* pass("1 minute")
        expect(yield* Effect.flip(lost)).toMatchObject({ _tag: "LeaseTaken", name: "merge" })
        expect(yield* store.rows("lease")).toEqual([])
      }))
    }).pipe(Effect.provide(project)))
})
