import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Option, Schedule, Stream } from "effect"
import { spawnSync } from "node:child_process"
import { join } from "node:path"
import { layerStoresOf } from "../../../../test/path/layer.ts"
import { makeWorld, outsideTemporary } from "../../../../test/support/world.ts"
import type { World } from "../../../../test/support/world.ts"
import type { Caller } from "../../../core/program/caller.ts"
import { writeSessionMark } from "../../../core/program/caller.ts"
import { layerRecords } from "../../../core/records/index.ts"
import { Uuid } from "../../../core/schema/ids.ts"
import { Files, Platform, Processes } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { boardMark } from "../board-left.ts"
import program from "../../../programs/supervise.ts"
import { modeNow, modeWanted, tellMode, wantedPath, wantMode } from "../wanted.ts"
import { DshProgram } from "./dsh-program.ts"
import { rebuildLease, supervisorLease } from "./leases.ts"
import { endLeft, hostMark } from "./left.ts"
import { supervise } from "./supervise.ts"

const owner: Caller = { _tag: "Owner", inputIsTerminal: true } as Caller
const service: Caller = { _tag: "Service" }
const actsAsDsh = join(import.meta.dirname, "../fixtures/acts-as-dsh.ts")

const lack = { says: "bubblewrap is not installed", fix: "sudo apt-get install bubblewrap" }
const platform = (system: "macos" | "linux") => Layer.mock(Platform)({ system, home: "/a", mstackHome: "/b", sandbox: Effect.succeed(lack) })
const of = (world: World, system: "macos" | "linux" = "macos", slow: ReadonlyArray<"slow"> = []) =>
  Layer.mergeAll(
    platform(system),
    Layer.succeed(DshProgram, {
      prepare: Effect.succeed({ program: process.execPath, args: [actsAsDsh, world.project, world.mstackHome, ...slow], env: world.env })
    }),
    layerRecords
  ).pipe(Layer.provideMerge(layerStoresOf(world)))

const alive = Effect.gen(function*() {
  const store = yield* Store
  const processes = yield* Processes
  return yield* store.waitFor(Effect.gen(function*() {
    const row = yield* store.row("service", { name: "dsh" })
    if (row?.pid == null || row.pid_started_at === null) return undefined
    const id = { pid: row.pid, startedAt: row.pid_started_at }
    return (yield* processes.isAlive(id)) ? id : undefined
  }))
})

/** Something of an earlier dsh, that goes on until somebody ends it. */
const leftBy = (cwd: string, env: Readonly<Record<string, string>>) =>
  Effect.flatMap(Processes, (processes) =>
    processes.start(process.execPath, ["-e", "console.log('here'); setInterval(() => {}, 1000)"], { cwd, env }).pipe(
      Effect.tap(({ stdout }) => Stream.runHead(stdout))
    ))

describe("supervise", () => {
  it.live("has one for each project, that pauses, goes on and stops when it is asked", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const processes = yield* Processes
        const first = yield* Effect.forkChild(supervise({}, service))
        const dsh = yield* alive
        expect(yield* Effect.flip(supervise({}, service))).toMatchObject({ _tag: "Refused", rule: "already-supervised" })
        expect(yield* Effect.flip(supervise({}, owner))).toMatchObject({ _tag: "Refused", rule: "already-supervised" })

        expect(yield* supervise({ pause: true }, owner)).toEqual({ state: "paused" })
        expect(yield* modeNow).toBe("pause")
        expect(yield* processes.isAlive(dsh)).toBe(true)
        // The one of the computer does not undo what a person asked
        expect(yield* Effect.flip(supervise({}, service))).toMatchObject({ rule: "already-supervised" })
        expect(yield* modeWanted).toBe("pause")
        expect(yield* supervise({}, owner)).toEqual({ state: "running" })
        expect(yield* modeNow).toBe("run")

        expect(yield* supervise({ stop: true }, owner)).toEqual({ state: "stopped" })
        expect(yield* Fiber.join(first)).toEqual({ state: "stopped" })
        expect(yield* processes.isAlive(dsh)).toBe(false)
        // And it stays so when the computer starts again
        expect(yield* supervise({}, service)).toEqual({ state: "stopped" })
        expect(yield* Effect.flatMap(Store, (store) => store.rows("lease"))).toEqual([])
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("a person that calls it while it stops takes it out of that, and dsh is the same one", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const store = yield* Store
        const files = yield* Files
        const processes = yield* Processes
        const waits = (name: string) => store.waitFor(Effect.map(store.rows("event", { subject: "dsh" }), (rows) => rows.find(({ data }) => (data as { waits: string }).waits === name)))
        const first = yield* Effect.forkChild(supervise({}, service))
        const dsh = yield* alive
        const stop = yield* Effect.forkChild(Effect.flip(supervise({ stop: true }, owner)))
        yield* waits("may-be-quiet")
        expect(yield* supervise({}, owner)).toEqual({ state: "running" })
        expect(yield* Fiber.join(stop)).toMatchObject({ _tag: "Unavailable", says: expect.stringContaining("something else") })
        // It is quiet now, and that is of a stop that nobody wants any more
        yield* files.write(join(world.project, "may-be-quiet"), "")
        yield* waits("may-go-on")
        yield* files.write(join(world.project, "may-go-on"), "")
        yield* Effect.repeat(modeNow, { until: (now) => now === "run", schedule: Schedule.spaced("50 millis") })
        expect(yield* processes.isAlive(dsh)).toBe(true)
        expect(yield* Effect.flip(supervise({}, owner))).toMatchObject({ rule: "already-supervised" })

        expect(yield* supervise({ stop: true }, owner)).toEqual({ state: "stopped" })
        expect(yield* Fiber.join(first)).toEqual({ state: "stopped" })
        expect(yield* processes.isAlive(dsh)).toBe(false)
      }).pipe(Effect.provide(of(world, "macos", ["slow"])))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("is refused while a `rebuild` is at work, and it says that it is one", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.scoped(Effect.gen(function*() {
        const store = yield* Store
        yield* Effect.andThen(store.lease(rebuildLease, "30 seconds"), store.lease(supervisorLease, "30 seconds"))
        const error = yield* Effect.flip(supervise({}, service))
        expect(error).toMatchObject({ rule: "already-supervised", satisfy: "Call this again when it ends" })
        expect(error.message).toContain(`\`mstack rebuild\` is at work in this project: the process ${process.pid}`)
      })).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("a person that calls it when the one that had it was already ending has it", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const store = yield* Store
        yield* Effect.andThen(wantMode("stop"), tellMode("stop"))
        const mine = yield* Effect.scoped(Effect.gen(function*() {
          yield* store.lease("supervisor", "30 seconds")
          const its = yield* Effect.forkDetach(supervise({}, owner))
          yield* Effect.repeat(modeWanted, { until: (now) => now === "run", schedule: Schedule.spaced("50 millis") })
          return its
        }))
        yield* alive
        expect(yield* supervise({ stop: true }, owner)).toEqual({ state: "stopped" })
        expect(yield* Fiber.join(mine)).toEqual({ state: "stopped" })
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("a person that calls it while the one that has it lets it go leaves the project with dsh", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const store = yield* Store
        const processes = yield* Processes
        const called: Array<unknown> = []
        const call = Effect.provideContext(
          Effect.flatMap(supervise({}, owner), (did) => Effect.sync(() => void called.push(did))),
          yield* Effect.context<Effect.Services<ReturnType<typeof supervise>>>()
        )
        // Once, when it did all of its work and still has the lease
        const letsGo: Store["Service"] = {
          ...store,
          lease: (name, lasts) =>
            Effect.tap(store.lease(name, lasts), () => Effect.addFinalizer(() => called.length > 0 ? Effect.void : Effect.orDie(call)))
        }
        const first = yield* Effect.forkChild(Effect.provideService(supervise({}, service), Store, letsGo))
        const dsh = yield* alive
        // dsh dies before it says that it is quiet
        yield* wantMode("stop")
        yield* store.waitFor(store.row("event", { subject: "dsh" }))
        yield* processes.endGroup(dsh, 0)
        const next = yield* store.waitFor(store.row("service", { name: "dsh", pid: { not: dsh.pid } })).pipe(
          Effect.raceFirst(Effect.andThen(Fiber.join(first), Effect.die("it ended, and nobody has the project")))
        )
        expect(called).toEqual([{ state: "running" }])
        expect(yield* processes.identify(next.pid!)).toBeDefined()
        yield* Fiber.interrupt(first)
      }).pipe(Effect.provide(of(world, "macos", ["slow"])))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("starts dsh again when it dies, and ends it when it is itself ended", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const store = yield* Store
        const processes = yield* Processes
        const its = yield* Effect.forkChild(supervise({}, service))
        const first = yield* alive
        yield* processes.endGroup(first, 0)
        const second = yield* store.waitFor(Effect.map(store.row("service", { name: "dsh", pid: { not: first.pid } }), (row) => row))
        yield* Fiber.interrupt(its)
        expect(yield* processes.identify(second.pid!)).toBeUndefined()
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("the computer starts again a project that a setup stopped and could not give back, and not one that a person stopped", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const files = yield* Files
        const start = program.handlers.only.run({} as never, { caller: service, requestId: Uuid.make("7a0c9f2e-95d8-4f5c-9f0e-0d6a5a1b2c40") }) as unknown as ReturnType<typeof supervise>
        yield* files.write(wantedPath(world.project), "stop\n")
        expect(yield* start).toEqual({ state: "stopped" })
        yield* files.write(wantedPath(world.project), "stop \n")
        const its = yield* Effect.forkChild(start)
        yield* alive
        expect(yield* modeWanted).toBe("run")
        yield* supervise({ stop: true }, owner)
        yield* Fiber.join(its)
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("asked with nobody that supervises, it is so from the start", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        expect(yield* supervise({ pause: true }, owner)).toEqual({ state: "paused" })
        expect(yield* modeWanted).toBe("pause")
        expect(yield* supervise({ stop: true }, owner)).toEqual({ state: "stopped" })
        expect(yield* modeNow).toBe("stop")
        // One pause for the figures, that goes on
        expect((yield* (yield* Store).rows("event", { subject: "supervisor" })).map(({ kind }) => kind)).toEqual(["service.paused"])
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("the lease of one that was killed holds nobody, and the dsh that it left is waited for until it is quiet, and ended", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const store = yield* Store
        const held = (pid: number) => store.transaction((tx) => tx.put("lease", { name: "supervisor", holder: `${pid}/its`, expires_at: "2999-01-01T00:00:00.000Z" as never }))
        yield* held(spawnSync("true").pid)
        const soon = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.timeoutOption(work, "20 seconds")
        expect(yield* soon(supervise({ stop: true }, owner))).toEqual(Option.some({ state: "stopped" }))

        // One that is there has it, whatever its clock says
        yield* wantMode("run")
        yield* tellMode("run")
        yield* held(process.ppid)
        expect(yield* Effect.timeoutOption(supervise({ stop: true }, owner), "3 seconds")).toEqual(Option.none())

        // Of the dead one there is still a dsh, in the middle of its turns
        yield* held(spawnSync("true").pid)
        const { isAlive } = yield* Processes
        const dsh = yield* leftBy(world.root, {})
        const board = yield* leftBy(world.root, boardMark(world.project))
        const isSeen = (seen_at: string) => store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: dsh.pid, pid_started_at: dsh.startedAt, seen_at: seen_at as never }))
        yield* isSeen(new Date().toISOString())
        const stop = yield* Effect.forkChild(supervise({ stop: true }, owner))
        yield* Effect.sleep("2 seconds")
        expect(stop.pollUnsafe()).toBeUndefined()
        expect(yield* isAlive(dsh)).toBe(true)
        yield* tellMode("stop")
        expect(yield* soon(Fiber.join(stop))).toEqual(Option.some({ state: "stopped" }))
        expect(yield* Effect.filter([dsh, board], isAlive)).toEqual([])

        // And one that does nothing any more is not waited for
        yield* tellMode("run")
        const silent = yield* leftBy(world.root, {})
        yield* store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: silent.pid, pid_started_at: silent.startedAt, seen_at: "2026-12-22T10:00:00.000Z" as never }))
        expect(yield* soon(supervise({ stop: true }, owner))).toEqual(Option.some({ state: "stopped" }))
        expect(yield* isAlive(silent)).toBe(false)
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 90_000)

  it.live("ends what an earlier dsh left, and nothing of another project", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      yield* Effect.gen(function*() {
        const store = yield* Store
        const processes = yield* Processes
        const mark = (project: string) => ({ MSTACK_SESSION: writeSessionMark({ session: "a", address: "general-cto", project }) })
        const host = yield* leftBy(world.root, {})
        const check = yield* leftBy(world.root, {})
        const ofRole = yield* leftBy(world.root, mark(world.project))
        const ofOther = yield* leftBy(world.root, mark("/another/project"))
        const isSomebody = yield* leftBy(world.root, {})
        // dsh was killed before it wrote its row
        const board = yield* leftBy(world.root, boardMark(world.project))
        const boardOfOther = yield* leftBy(world.root, boardMark("/another/project"))
        const early = yield* leftBy(world.root, hostMark(world.project))
        const earlyOfOther = yield* leftBy(world.root, hostMark("/another/project"))
        const row = (id: string, pid: number, pid_started_at: string) =>
          ({ id: Uuid.make(id), purpose: "check", session: null, marker: "check", pid, pid_started_at, group: pid, state: "running" } as const)
        yield* store.transaction((tx) =>
          Effect.gen(function*() {
            yield* tx.put("service", { name: "dsh", port: null, pid: host.pid, pid_started_at: host.startedAt, seen_at: tx.at })
            yield* tx.insert("process", row("7a0c9f2e-95d8-4f5c-9f0e-0d6a5a1b2c30", check.pid, check.startedAt))
            // The pid of something that ended is of another program now
            yield* tx.insert("process", row("7a0c9f2e-95d8-4f5c-9f0e-0d6a5a1b2c31", isSomebody.pid, "another start"))
          }))
        expect(yield* endLeft(world.project)).toBe(5)
        const still = yield* Effect.filter([host, check, ofRole, ofOther, isSomebody, board, boardOfOther, early, earlyOfOther], processes.isAlive)
        expect(still.map(({ pid }) => pid)).toEqual([ofOther.pid, isSomebody.pid, boardOfOther.pid, earlyOfOther.pid])
        expect(yield* store.rows("process", { state: "running" })).toEqual([])
      }).pipe(Effect.provide(of(world)))
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("refuses a project in a temporary folder", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      expect(yield* Effect.flip(supervise({}, service)).pipe(Effect.provide(of(world)))).toMatchObject({ _tag: "Refused", rule: "temporary-folder" })
    }).pipe(Effect.provide(layerSystem)), 60_000)

  it.live("does not start on Linux without bubblewrap", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ inside: outsideTemporary })
      const error = yield* Effect.flip(supervise({}, service)).pipe(Effect.provide(of(world, "linux")))
      expect(error).toMatchObject({ _tag: "Unavailable", needs: "bubblewrap", says: expect.stringContaining(lack.fix) })
    }).pipe(Effect.provide(layerSystem)), 60_000)
})
