import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Stream } from "effect"
import { randomBytes } from "node:crypto"
import { mkdirSync, readdirSync, writeFileSync } from "node:fs"
import { createServer } from "node:net"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { layerStoresOf } from "../../../test/path/layer.ts"
import { pass, setClock } from "../../../test/support/clock.ts"
import { layerStore } from "../../../test/support/store.ts"
import { makeWorld } from "../../../test/support/world.ts"
import { layer as layerBus } from "../../bus/index.ts"
import { logFolder, oldLogs } from "../../bus/server.ts"
import { Place } from "../../core/program/place.ts"
import { layerRecords } from "../../core/records/index.ts"
import { Address } from "../../core/schema/address.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Uuid } from "../../core/schema/ids.ts"
import { Bus } from "../../core/services/bus.ts"
import { Processes } from "../../core/services/platform.ts"
import type { RunningProcess } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import { layerSystem } from "../../platform/layer.ts"
import { boardMark } from "./board-left.ts"
import fiber from "./fibers/bus.ts"
import type { Host } from "./host.ts"

const run = fiber.run as Effect.Effect<unknown, Error, Host>

/** A program that has a port, and is not the board. */
const taken = Effect.acquireRelease(
  Effect.callback<{ readonly port: number; readonly close: () => void }>((resume) => {
    const server = createServer((socket) => socket.destroy())
    server.listen(0, "127.0.0.1", () => resume(Effect.succeed({ port: (server.address() as AddressInfo).port, close: () => server.close() })))
  }),
  ({ close }) => Effect.sync(close)
)

describe("the server of the board", () => {
  it.live("goes to another port when its own is taken, and ends the ones that an earlier dsh left, written down or not", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      yield* Effect.gen(function*() {
        const store = yield* Store
        const processes = yield* Processes
        const { port } = yield* taken
        const server = (env: Readonly<Record<string, string>>) =>
          Effect.tap(
            processes.start(process.execPath, ["-e", "console.log(1); setInterval(() => {}, 1000)"], { env: { ...world.env, ...env } }),
            ({ stdout }) => Stream.runHead(stdout)
          )
        const old = yield* server({})
        const unknown = yield* server(boardMark(world.project))
        const ofAnother = yield* server(boardMark(`${world.project}2`))
        yield* store.transaction((tx) =>
          Effect.gen(function*() {
            yield* tx.put("service", { name: "bus", port, pid: old.pid, pid_started_at: old.startedAt, seen_at: tx.at })
            yield* tx.insert("process", {
              id: Uuid.make("7a0c9f2e-95d8-4f5c-9f0e-0d6a5a1b2c30"), purpose: "bus", session: null, marker: "bus",
              pid: old.pid, pid_started_at: old.startedAt, group: old.group, state: "running"
            })
            yield* tx.send({ kind: "question", from: Address.make("general-cto"), to: Address.make("controller"), subject: "web", body: { text: "Which one?" } })
          }))
        yield* Effect.forkScoped(run as Effect.Effect<unknown, Error>)
        // Posted by what `recover` does when the server answers, or by whoever delivers
        const bus = yield* Bus
        yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.ignore(bus.deliver), Effect.sleep("50 millis"))))
        yield* store.waitFor(Effect.map(store.rows("outbox"), ([row]) => row?.bus_id ?? undefined))
        expect((yield* store.row("service", { name: "bus" }))?.port).not.toBe(port)
        expect(yield* processes.isAlive(old)).toBe(false)
        expect(yield* processes.isAlive(unknown)).toBe(false)
        expect(yield* processes.isAlive(ofAnother)).toBe(true)
        expect(yield* store.rows("process", { state: "running" })).toHaveLength(1)
      }).pipe(Effect.provide(layerBus.pipe(Layer.provideMerge(layerRecords), Layer.provideMerge(layerStoresOf(world)))))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("starts with a new log when the file is not one of a database any more, and what waited is sent", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      yield* Effect.gen(function*() {
        const store = yield* Store
        yield* Effect.sync(() => {
          mkdirSync(logFolder(world.project), { recursive: true })
          writeFileSync(join(logFolder(world.project), "local.db"), randomBytes(8192))
        })
        yield* store.transaction((tx) =>
          tx.send({ kind: "question", from: Address.make("general-cto"), to: Address.make("controller"), subject: "web", body: { text: "Which one?" } }))
        yield* Effect.forkScoped(run as Effect.Effect<unknown, Error>)
        const bus = yield* Bus
        yield* Effect.forkScoped(Effect.forever(Effect.andThen(Effect.ignore(bus.deliver), Effect.sleep("50 millis"))))
        yield* store.waitFor(Effect.map(store.rows("outbox"), ([row]) => row?.bus_id ?? undefined))
        expect(readdirSync(oldLogs(world.project))).toHaveLength(1)
        const flag = yield* store.waitFor(store.row("flag", {}))
        expect(yield* store.readText({ path: flag.text_path, sha256: flag.text_sha256 })).toContain(".mstack/bus-old/")
      }).pipe(Effect.provide(layerBus.pipe(Layer.provideMerge(layerRecords), Layer.provideMerge(layerStoresOf(world)))))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  /** A board that answers as `is` says, with a server that goes on for ever. */
  const board = (is: { health: "well" | "damaged"; position: number }) => {
    const did: Array<string> = []
    let running = 0
    const layer = Layer.mergeAll(
      Layer.mock(Place)({ folder: "/a", mstackHome: "/b", env: {}, project: Effect.succeed({ name: "facturas", path: "/a" } as never) }),
      Layer.mock(Bus)({
        server: () => ({ program: "board", args: [], env: {} }),
        recover: Effect.void,
        health: Effect.suspend(() => is.health === "well" ? Effect.void : Effect.fail(new Unavailable({ needs: "the bus", says: "its log cannot be read" }))),
        newLog: Effect.sync(() => {
          did.push(`a new log, with ${running} running`)
          is.health = "well"
          is.position = 0
        })
      }),
      Layer.mock(Processes)({
        withMarker: () => Effect.succeed([]),
        start: () =>
          Effect.gen(function*() {
            did.push("start")
            running += 1
            yield* Effect.addFinalizer(() => Effect.sync(() => void (running -= 1)))
            return { pid: 7, startedAt: "a", group: 7, stdout: Stream.never, stderr: Stream.never, exitCode: Effect.never, write: () => Effect.void, end: Effect.void } satisfies RunningProcess
          })
      })
    ).pipe(Layer.provideMerge(layerStore))
    return { did, layer }
  }

  it.effect("a log that cannot be read three times is moved, and a CTO is told", () => {
    const is = { health: "damaged" as "well" | "damaged", position: 0 }
    const { did, layer } = board(is)
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      // The port is asked of the system, and no clock moves that
      yield* store.transaction((tx) => tx.put("service", { name: "bus", port: 4000, pid: null, pid_started_at: null, seen_at: null }))
      yield* Effect.forkScoped(run as Effect.Effect<unknown, Error>)
      yield* pass("2 minutes")
      expect(did).toEqual(["start"])
      yield* pass("1 minute")
      expect(did).toEqual(["start", "a new log, with 0 running", "start"])
      const [flag] = yield* store.rows("flag")
      expect(yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 })).toContain(".mstack/bus-old/")
      yield* pass("1 hour")
      expect(did).toHaveLength(3)
    }).pipe(Effect.provide(layer))
  })

  it.effect("a long log is changed when nobody works, and nobody is told", () => {
    const { did, layer } = board({ health: "well", position: 0 })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.put("service", { name: "bus", port: 4000, pid: null, pid_started_at: null, seen_at: null })
          yield* tx.put("bus_cursor", { generation: "one", position: 50_001 })
          yield* tx.send({ kind: "question", from: Address.make("general-cto"), to: Address.make("controller"), subject: "web", body: { text: "Which one?" } })
        }))
      yield* Effect.forkScoped(run as Effect.Effect<unknown, Error>)
      yield* pass("5 minutes")
      // Something is on its way
      expect(did).toEqual(["start"])
      yield* store.transaction((tx) => tx.update("outbox", {}, { bus_id: "1" }))
      yield* pass("1 minute")
      expect(did.slice(0, 3)).toEqual(["start", "a new log, with 0 running", "start"])
      expect(yield* store.rows("flag")).toEqual([])
    }).pipe(Effect.provide(layer))
  })
})
