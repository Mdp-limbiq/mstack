import { expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { join } from "node:path"
import { layerRecords } from "../../src/core/records/index.ts"
import { Files, Platform, Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { DshProgram } from "../../src/dsh/supervisor/outside/dsh-program.ts"
import { logOf } from "../../src/dsh/supervisor/outside/one-life.ts"
import { supervise } from "../../src/dsh/supervisor/outside/supervise.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { Turn } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { confirm, ctosOf, first, recordsOf, waitUntilClosed, workersOf } from "./case.ts"
import { prepareDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

it.live("`supervise` brings dsh back after it is killed, holds a pause, and ends it when it is asked to stop", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(first) })
    const waiting = gate()
    const [writer, reviewer] = workersOf(first, join(world.project, "outside.txt"))
    const model = yield* makeModelServer({
      sessions: [
        ...ctosOf([first]),
        { ...writer!, turns: [[say("Nobody hears this", { hold: waiting })], ...writer!.turns as ReadonlyArray<Turn>] },
        reviewer!
      ]
    })
    const its = yield* prepareDsh(world, model.url)
    const layer = Layer.mergeAll(
      Layer.succeed(DshProgram, { prepare: Effect.succeed(its) }),
      Layer.mock(Platform)({ system: "macos", home: world.home, mstackHome: world.mstackHome }),
      layerRecords
    ).pipe(Layer.provideMerge(layerStoresOf(world)))
    const owner = { _tag: "Owner", inputIsTerminal: true } as const
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes
      const running = Effect.map(store.row("service", { name: "dsh" }), (row) =>
        row?.pid == null || row.pid_started_at === null ? undefined : { pid: row.pid, startedAt: row.pid_started_at })

      // Paused before it began: dsh is there, and nobody works
      yield* supervise({ pause: true }, owner)
      yield* confirm(world, first)
      const one = yield* Effect.forkChild(supervise({}, { _tag: "Service" }))
      const before = yield* store.waitFor(running)
      yield* store.waitFor(store.row("inbox", { address: "general-cto" as never, state: "waiting" }))
      expect(model.requests).toEqual([])

      expect(yield* supervise({}, owner)).toEqual({ state: "running" })
      yield* waiting.arrived
      yield* processes.endGroup(before, 0)

      yield* waitUntilClosed(world, first, true)
      const after = yield* running
      expect(after?.pid).not.toBe(before.pid)
      expect(yield* (yield* Files).read(logOf(world.project))).toContain(`the turn of writer/${first.change} was cut`)

      expect(yield* supervise({ stop: true }, owner)).toEqual({ state: "stopped" })
      expect(yield* Fiber.join(one)).toEqual({ state: "stopped" })
      expect(yield* processes.isAlive(after!)).toBe(false)
      expect(yield* store.rows("process", { state: "running" })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layer))
  }).pipe(Effect.provide(layerSystem)), 360_000)
