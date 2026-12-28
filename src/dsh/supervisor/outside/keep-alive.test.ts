import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Schedule, Stream } from "effect"
import { pass, setClock } from "../../../../test/support/clock.ts"
import { layerRecords } from "../../../../test/support/records.ts"
import { layerStore } from "../../../../test/support/store.ts"
import { Place } from "../../../core/program/place.ts"
import { Files, Processes } from "../../../core/services/platform.ts"
import type { RunningProcess } from "../../../core/services/platform.ts"
import { Records } from "../../../core/services/records.ts"
import { Store } from "../../../core/services/store.ts"
import { tellMode, wantMode } from "../wanted.ts"
import { DshProgram } from "./dsh-program.ts"
import { keepAlive } from "./keep-alive.ts"
import { untilStopped } from "./one-life.ts"

// The hours of `supervise`, with a clock that the test moves and no program that runs.

type Life = "says nothing" | "falls silent" | "is well" | "is well for an hour"

/** Each dsh that is started lives as `lives` says, in order. The last one is repeated. */
const world = (lives: ReadonlyArray<Life>, whenItEnds: Effect.Effect<void, unknown, Files | Place> = Effect.void) => {
  const kept = new Map<string, string>()
  const started: Array<number> = []
  /** It says that nobody works only while it leaves dsh down. */
  const down = { now: false }
  const files = Layer.merge(
    Layer.mock(Place)({ folder: "/a", mstackHome: "/b", env: {}, project: Effect.succeed({ name: "facturas", path: "/a" } as never) }),
    Layer.mock(Files)({
      makeFolder: () => Effect.void,
      readIfThere: (path) => Effect.sync(() => kept.get(path)),
      tail: () => Effect.succeed("the last thing that dsh said"),
      write: (path, content) => Effect.sync(() => {
        kept.set(path, String(content))
        if (path.endsWith("/now")) down.now = true
      })
    })
  )
  const layer = Layer.mergeAll(
    layerRecords(),
    Layer.succeed(DshProgram, { prepare: Effect.succeed({ program: "dsh", args: [], env: {} }) }),
    Layer.effect(Processes, Effect.map(Effect.all([Store, Effect.context<Files | Place>()]), ([store, context]) =>
      Processes.of({
        endGroup: () => Effect.succeed(false),
        orphansIn: () => Effect.succeed([]),
        withMarker: () => Effect.succeed([]),
        start: () =>
          Effect.gen(function*() {
            const pid = started.push(started.length + 1)
            down.now = false
            yield* Effect.addFinalizer(() => Effect.ignore(Effect.provideContext(whenItEnds, context)))
            const life = lives[Math.min(pid, lives.length) - 1]!
            const says = store.transaction((tx) =>
              tx.put("service", { name: "dsh", port: null, pid, pid_started_at: `start ${pid}`, seen_at: tx.at }))
            if (life === "falls silent") yield* says
            if (life === "is well for an hour") {
              yield* Effect.forkScoped(Effect.repeat(says, { schedule: Schedule.spaced("10 seconds"), times: 360 }))
            }
            if (life === "is well") yield* Effect.forkScoped(Effect.repeat(says, Schedule.spaced("10 seconds")))
            return { pid, startedAt: `start ${pid}`, group: pid, stdout: Stream.empty, stderr: Stream.empty, exitCode: Effect.never, write: () => Effect.void, end: Effect.void } satisfies RunningProcess
          }).pipe(Effect.orDie)
      } as Partial<Processes["Service"]> as Processes["Service"])))
  ).pipe(Layer.provideMerge(files), Layer.provideMerge(layerStore))
  const untilDown = Effect.repeat(Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))), { until: () => down.now })
  return { layer, started, untilDown }
}

describe("supervise, by the clock", () => {
  it.effect("starts and restarts dsh with one flag when settings cannot be read", () => {
    const { layer, started } = world(["says nothing", "is well"])
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* Effect.forkChild(keepAlive("/a"))
      yield* pass("32 seconds")
      expect(started).toEqual([1, 2])
      expect(yield* store.rows("outbox", { kind: "flag", subject: "supervisor" })).toHaveLength(1)
    }).pipe(Effect.provide(layerRecords({ mstackYaml: { base: "" } })), Effect.provide(layer))
  })

  it.effect("gives the plugin thirty seconds to load, and after three times leaves dsh down for ten minutes and says it", () => {
    const { layer, started } = world(["says nothing", "says nothing", "says nothing", "is well"])
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* Effect.forkChild(keepAlive("/a"))
      yield* pass("29 seconds")
      expect(started).toEqual([1])
      yield* pass("2 seconds")
      expect(started).toEqual([1, 2])
      yield* pass("62 seconds")
      expect(started).toEqual([1, 2, 3])
      // Its text is read from a file of mstack, and no clock moves that
      const told = yield* store.waitFor(store.row("outbox", { kind: "notice" }))
      expect(told.address).toBe("controller")
      const [flag] = yield* store.rows("flag")
      expect(yield* store.readText({ path: flag!.text_path, sha256: flag!.text_sha256 })).toContain("the last thing that dsh said")
      expect((yield* store.rows("outbox", { kind: "flag" })).map(({ address }) => address)).toEqual(["general-cto"])
      const [notice] = yield* (yield* Records).list("notice")
      expect(notice?.value.header.kind).toBe("stopped")
      expect(notice?.value.before).toContain("El trabajo está detenido")
      yield* pass("9 minutes")
      expect(started).toEqual([1, 2, 3])
      yield* pass("1 minute")
      expect(started).toEqual([1, 2, 3, 4])
      yield* pass("1 hour")
      expect(started).toEqual([1, 2, 3, 4])
    }).pipe(Effect.provide(layer))
  })

  it.effect("tells the owner once in each stop, however long it is, and again when dsh was well in between", () => {
    const nothing = Array.from({ length: 6 }, () => "says nothing" as const)
    const { layer, started, untilDown } = world([...nothing, "is well for an hour", ...nothing, "is well"])
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const told = store.rows("outbox", { kind: "notice" })
      yield* Effect.forkChild(keepAlive("/a"))
      yield* pass("93 seconds")
      yield* untilDown
      expect(yield* told).toHaveLength(1)
      yield* pass("10 minutes")
      yield* pass("93 seconds")
      yield* untilDown
      expect(started).toHaveLength(6)
      expect(yield* told).toHaveLength(1)
      yield* pass("10 minutes")
      expect(started).toHaveLength(7)
      yield* pass("62 minutes")
      yield* pass("93 seconds")
      yield* untilDown
      // The end of the one that was well is the first of these three
      expect(started).toHaveLength(9)
      const both = yield* told
      expect(new Set(both.map(({ subject }) => subject)).size).toBe(2)
      expect(yield* store.rows("flag")).toHaveLength(2)
    }).pipe(Effect.provide(layer))
  })

  it.effect("ends a dsh whose plugin says nothing for a minute", () => {
    const { layer, started } = world(["falls silent", "is well"])
    return Effect.gen(function*() {
      yield* setClock()
      yield* Effect.forkChild(keepAlive("/a"))
      yield* pass("55 seconds")
      expect(started).toEqual([1])
      yield* pass("10 seconds")
      expect(started).toEqual([1, 2])
      yield* pass("1 hour")
      expect(started).toEqual([1, 2])
    }).pipe(Effect.provide(layer))
  })

  it.effect("a stop that somebody takes back does not end dsh, whether it is quiet by then or never says so", () => {
    const { layer } = world(["is well"])
    return Effect.gen(function*() {
      yield* setClock()
      const isOver = { now: false }
      const its = yield* Effect.forkChild(Effect.tap(untilStopped, () => Effect.sync(() => void (isOver.now = true))))
      yield* wantMode("stop")
      yield* pass("2 seconds")
      yield* wantMode("run")
      yield* tellMode("stop")
      yield* pass("2 seconds")
      yield* tellMode("run")
      yield* pass("10 minutes")
      expect(isOver.now).toBe(false)
      yield* wantMode("stop")
      yield* pass("239 seconds")
      expect(isOver.now).toBe(false)
      yield* pass("2 seconds")
      yield* Fiber.join(its)
    }).pipe(Effect.provide(layer))
  })

  it.effect("starts dsh again when somebody takes the stop back while it ends", () => {
    const { layer, started } = world(["is well"], wantMode("run"))
    return Effect.gen(function*() {
      yield* setClock()
      const its = yield* Effect.forkChild(keepAlive("/a"))
      yield* pass("20 seconds")
      yield* Effect.andThen(wantMode("stop"), tellMode("stop"))
      yield* pass("2 seconds")
      expect(started).toEqual([1, 2])
      yield* Fiber.interrupt(its)
    }).pipe(Effect.provide(layer))
  })

  it.effect("is asked to stop while dsh is down, and ends", () => {
    const { layer, started } = world(["says nothing"])
    return Effect.gen(function*() {
      yield* setClock()
      const its = yield* Effect.forkChild(keepAlive("/a"))
      yield* pass("2 minutes")
      expect(started).toEqual([1, 2, 3])
      yield* wantMode("stop")
      yield* pass("1 second")
      yield* Fiber.join(its)
    }).pipe(Effect.provide(layer))
  })
})
