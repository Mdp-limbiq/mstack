import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { randomUUID } from "node:crypto"
import { existsSync } from "node:fs"
import { createServer } from "node:net"
import { networkInterfaces } from "node:os"
import { dirname } from "node:path"
import { Computer } from "../../../test/support/platform.ts"
import abandon from "../../programs/abandon.ts"
import merge from "../../programs/merge.ts"
import { exitCodeOf } from "../schema/errors.ts"
import type { TimedOut } from "../schema/errors.ts"
import { ProjectName, Uuid } from "../schema/ids.ts"
import { Processes } from "../services/platform.ts"
import { MachineStore, Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import { callProgram, generalCto, owner, supervisor } from "../tree/fixtures/call.ts"
import type { ShopOptions } from "../tree/fixtures/shop.ts"
import { layerOffice, left, nothingIsLeft, openChange, openReview, serveAs, slots, supervise, Tight, until, writer } from "./fixtures/office.ts"
import { ask, servePage } from "./fixtures/page.ts"
import { reviewerOf, reviewSides, untilStopped } from "./sides.ts"

const officeTest = (name: string, options: ShopOptions, test: Effect.Effect<unknown, unknown, any>) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.scoped, Effect.provide(layerOffice(options)))) as Effect.Effect<void, unknown>)

const gigabyte = 1024 ** 3
const memory = { total: 48 * gigabyte, free: 24 * gigabyte, pressure: "none" as const }
const waiting = Effect.flatMap(MachineStore, (machine) => machine.rows("waiting"))

describe("it stops", () => {
  officeTest("when the change is merged, and its log goes with its clone", {}, Effect.gen(function*() {
    yield* supervise
    const { change, folder } = yield* openChange("dates", { approved: "2026-12-21T10:00:00.000Z" })
    const { log } = yield* serveAs(writer("dates"), { change })
    expect(existsSync(log)).toBe(true)
    expect((yield* callProgram(merge, supervisor, { run: true })).answers).toMatchObject([{ change, result: "merged" }])
    expect(yield* until("dates", "change", ({ state }) => state === "stopped")).toMatchObject({ end_reason: "the change is merged", pid: null })
    yield* nothingIsLeft
    expect(existsSync(folder)).toBe(false)
    yield* until("dates", "change", ({ log_path }) => log_path === null)
    expect(existsSync(dirname(log))).toBe(false)
  }))

  officeTest("when the change is merged, and its clone stays until it stopped", {
    mstackYaml: { serve: { ...servePage, command: "trap '' TERM; while true; do node server.mjs; sleep 1; done" } }
  }, Effect.gen(function*() {
    yield* supervise
    const { change, folder } = yield* openChange("dates", { approved: "2026-12-21T10:00:00.000Z" })
    yield* serveAs(writer("dates"), { change })
    const merging = yield* Effect.forkChild(callProgram(merge, supervisor, { run: true }))
    yield* until("dates", "change", ({ state }) => state === "stopping")
    expect(existsSync(folder)).toBe(true)
    yield* Fiber.join(merging)
    expect(yield* until("dates", "change", () => true)).toMatchObject({ state: "stopped" })
    yield* nothingIsLeft
    expect(existsSync(folder)).toBe(false)
  }))

  officeTest("when the change is abandoned", {}, Effect.gen(function*() {
    yield* supervise
    const { change } = yield* openChange("dates")
    yield* serveAs(writer("dates"), { change })
    yield* callProgram(abandon, generalCto, { change, reason: "Nobody needs it any more" })
    expect(yield* until("dates", "change", ({ state }) => state === "stopped")).toMatchObject({ end_reason: "the change is abandoned" })
    yield* nothingIsLeft
  }))

  officeTest("when the session of its reviewer ends, for its two folders and not for the one of the change", {}, Effect.gen(function*() {
    yield* supervise
    const { change, commit } = yield* openChange("dates")
    const { caller, session } = yield* openReview(change, commit)
    yield* Effect.all([serveAs(caller, { change, side: "base" }), serveAs(caller, { change }), serveAs(writer("dates"), { change })], { concurrency: 3 })
    expect(yield* slots).toHaveLength(3)
    expect(yield* left).toHaveLength(3)
    const store = yield* Store
    yield* store.transaction((tx) => tx.update("session", { id: session }, { state: "ended" }))
    for (const side of ["base", "branch"] as const) {
      expect(yield* until("dates", side, ({ state }) => state === "stopped")).toMatchObject({ end_reason: "the session of its reviewer ended" })
    }
    expect(yield* store.row("serve", { side: "change" })).toMatchObject({ state: "ready" })
    expect(yield* slots).toHaveLength(1)
    expect(yield* left).toHaveLength(1)
    // The log goes when its folder does
    const { log_path } = yield* until("dates", "base", () => true)
    expect(existsSync(log_path!)).toBe(true)
    const workspaces = yield* Workspaces
    yield* workspaces.remove(workspaces.folderOf(reviewerOf(change)))
    yield* until("dates", "base", (row) => row.log_path === null)
    expect(existsSync(log_path!)).toBe(false)
  }))

  officeTest("when it ends by itself, and it can be asked for again", {
    mstackYaml: { serve: { command: "exec node server.mjs", ready: { path: "/page" } } }
  }, Effect.gen(function*() {
    yield* supervise
    const { change } = yield* openChange("dates")
    const { url } = yield* serveAs(writer("dates"), { change })
    const { pid } = yield* until("dates", "change", ({ state }) => state === "ready")
    process.kill(pid!, "SIGKILL")
    expect(yield* until("dates", "change", ({ state }) => state === "stopped")).toMatchObject({ end_reason: "it ended by itself, with 137" })
    yield* nothingIsLeft
    expect(yield* serveAs(writer("dates"), { change })).toMatchObject({ url })
  }))

  officeTest("with the memory short for two minutes, one at a time and first the one that was asked for longest ago", {}, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    yield* openChange("prices")
    yield* serveAs(writer("dates"), { change: "dates" })
    yield* serveAs(writer("prices"), { change: "prices" })
    const tight = yield* Tight
    tight.now = true
    expect(yield* until("dates", "change", ({ state }) => state === "stopped")).toMatchObject({ end_reason: "the computer was short of memory" })
    tight.now = false
    expect(yield* until("prices", "change", () => true)).toMatchObject({ state: "ready" })
    expect(yield* left).toHaveLength(1)
    expect(yield* serveAs(writer("dates"), { change: "dates" })).toMatchObject({ url: expect.any(String) })
  }))

  officeTest("when the supervisor ends", {}, Effect.gen(function*() {
    yield* openChange("dates")
    yield* Effect.scoped(Effect.gen(function*() {
      yield* supervise
      yield* serveAs(writer("dates"), { change: "dates" })
      expect(yield* left).toHaveLength(1)
    }))
    expect(yield* until("dates", "change", () => true)).toMatchObject({ state: "stopped", end_reason: "dsh ended" })
    yield* nothingIsLeft
  }))
})

describe("its place", () => {
  officeTest("waits for the memory, and says so", {}, Effect.gen(function*() {
    yield* supervise
    const computer = yield* Computer
    yield* computer.set({ memory: { ...memory, pressure: "high" } })
    const { commit } = yield* openChange("dates")
    const machine = yield* MachineStore
    const answer = yield* Effect.forkChild(serveAs(writer("dates"), { change: "dates" }))
    yield* machine.waitFor(machine.row("waiting", { purpose: "serve" }))
    expect(yield* waiting).toMatchObject([{ project: "facturas", purpose: "serve", class: 3 }])
    expect(yield* until("dates", "change", (row) => row.commit !== null)).toMatchObject({ state: "wanted", commit })
    yield* nothingIsLeft
    // Room for one more, and not for two
    yield* computer.set({ memory: { total: 5.5 * gigabyte, free: gigabyte, pressure: "none" } })
    expect(yield* Fiber.join(answer)).toMatchObject({ change: "dates" })
    expect(yield* slots).toMatchObject([{ weight: 1024 }])
    yield* machine.waitFor(Effect.map(machine.row("waiting", { purpose: "serve" }), (row) => row === undefined ? true : undefined))
    yield* openChange("prices")
    const other = yield* Effect.forkChild(Effect.flip(serveAs(writer("prices"), { change: "prices" })))
    yield* machine.waitFor(machine.row("waiting", { purpose: "serve" }))
    // Whoever no longer wants it is answered, and nobody waits any more
    expect(yield* serveAs(owner, { change: "prices", stop: true })).toMatchObject({ change: "prices", url: null })
    expect(yield* Fiber.join(other)).toMatchObject({ rule: "did-not-answer", says: expect.stringContaining("owner asked for it") })
    expect(yield* waiting).toEqual([])
  }))

  officeTest("with little memory left it is only for one that is alone", {}, Effect.gen(function*() {
    yield* supervise
    yield* (yield* Computer).set({ memory: { ...memory, pressure: "some" } })
    yield* openChange("dates")
    yield* openChange("prices")
    yield* serveAs(writer("dates"), { change: "dates" })
    const machine = yield* MachineStore
    const second = yield* Effect.forkChild(serveAs(writer("prices"), { change: "prices" }))
    yield* machine.waitFor(machine.row("waiting", { purpose: "serve" }))
    expect(yield* slots).toHaveLength(1)
    yield* serveAs(writer("dates"), { change: "dates", stop: true })
    expect(yield* Fiber.join(second)).toMatchObject({ change: "prices" })
  }))

  officeTest("with little memory left a reviewer has its two sides, and only when nothing else runs", {}, Effect.gen(function*() {
    yield* supervise
    yield* (yield* Computer).set({ memory: { ...memory, pressure: "some" } })
    const { change, commit } = yield* openChange("dates")
    const { caller } = yield* openReview(change, commit)
    yield* serveAs(writer("dates"), { change })
    const both = yield* Effect.forkChild(Effect.all([serveAs(caller, { change, side: "base" }), serveAs(caller, { change })], { concurrency: 2 }))
    const machine = yield* MachineStore
    yield* machine.waitFor(machine.row("waiting", { purpose: "serve" }))
    expect(yield* slots).toHaveLength(1)
    yield* serveAs(writer("dates"), { change, stop: true })
    expect(yield* Fiber.join(both)).toMatchObject([{ side: "base" }, { side: "branch" }])
    expect(yield* slots).toHaveLength(2)
  }))

  officeTest("has other ports when the ones that it had are of another project, that does not listen yet", {}, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    const first = yield* serveAs(writer("dates"), { change: "dates" })
    const { asked_at, port_base } = yield* until("dates", "change", ({ state }) => state === "ready")
    yield* serveAs(writer("dates"), { change: "dates", stop: true })
    const me = (yield* (yield* Processes).identify(process.pid))!
    const id = Uuid.make(randomUUID())
    const machine = yield* MachineStore
    const other = { id, project: ProjectName.make("otro"), purpose: "check", weight: 1, port_base, pid: me.pid, pid_started_at: me.startedAt, at: asked_at } as const
    yield* machine.transaction((tx) => tx.insert("slot", other))
    const second = yield* serveAs(writer("dates"), { change: "dates" })
    expect(second.url).not.toBe(first.url)
    expect(yield* Effect.promise(() => ask(second.url, "/page"))).toBe("dates")
    expect(yield* machine.row("slot", { id })).toMatchObject({ port_base })
  }))

  officeTest("has other ports when something listens on the ones that it had", {}, Effect.gen(function*() {
    yield* supervise
    yield* openChange("dates")
    const first = yield* serveAs(writer("dates"), { change: "dates" })
    yield* serveAs(writer("dates"), { change: "dates", stop: true })
    const base = Number(new URL(first.url!).port)
    // On the last of the ten
    yield* Effect.acquireRelease(
      Effect.promise(() => new Promise<ReturnType<typeof createServer>>((done) => {
        const server = createServer().listen(base + 9, "127.0.0.1", () => done(server))
      })),
      (server) => Effect.promise(() => new Promise((done) => server.close(done)))
    )
    const { url } = yield* serveAs(writer("dates"), { change: "dates" })
    expect(url).not.toBe(first.url)
    expect(yield* Effect.promise(() => ask(url, "/page"))).toBe("dates")
  }))

})

const hasNetwork = Object.values(networkInterfaces()).flat().some((one) => one !== undefined && !one.internal && !one.address.startsWith("fe80:"))

describe("the answer", () => {
  it.live.skipIf(!hasNetwork)("says that somebody in the same network can open it", () =>
    Effect.gen(function*() {
      yield* supervise
      yield* openChange("dates")
      expect((yield* serveAs(writer("dates"), { change: "dates" })).warning).toMatch(/^It also listens at .*same network can open it/)
    }).pipe(Effect.scoped, Effect.provide(layerOffice({ mstackYaml: { serve: { ...servePage, command: "PAGE_HOST=0.0.0.0 exec node server.mjs" } } }))) as Effect.Effect<void, unknown>)
})

it.effect("the program waits ten minutes at most, and what it asked for goes on waiting", () =>
  Effect.gen(function*() {
    // With no supervisor nobody does what it wants
    yield* openChange("dates")
    const answer = yield* Effect.forkChild(Effect.flip(serveAs(writer("dates"), { change: "dates" })))
    const store = yield* Store
    const wanted = store.row("serve", { state: "wanted" })
    yield* Effect.repeat(Effect.andThen(Effect.promise(() => new Promise((done) => setImmediate(done))), wanted), { until: (row) => row !== undefined })
    yield* TestClock.adjust("10 minutes")
    const error = yield* Fiber.join(answer)
    expect(error).toMatchObject({ _tag: "TimedOut", says: expect.stringContaining("the computer has no memory for it now") })
    expect(exitCodeOf(error as TimedOut)).toBe(4)
    expect(yield* wanted).toBeDefined()
  }).pipe(Effect.scoped, Effect.provide(layerOffice())) as Effect.Effect<void, unknown>)

it.live("who ends one that did not start is told of the commit that is there, also when somebody asks for it again at once", () =>
  Effect.gen(function*() {
    const { change, commit } = yield* openChange("dates")
    const store = yield* Store
    const asking = yield* Effect.forkChild(Effect.exit(serveAs(writer("dates"), { change })))
    const wanted = yield* until("dates", "change", ({ state }) => state === "wanted")
    const ending = yield* Effect.forkChild(serveAs(writer("dates"), { change, stop: true }))
    yield* until("dates", "change", ({ state }) => state === "stopping")
    yield* store.transaction((tx) => tx.put("serve", { ...wanted, asked_at: tx.at }))
    yield* store.transaction((tx) => tx.update("serve", { change }, { state: "ready", commit, unsaved: false, port_base: 20_000 as never, ready_at: tx.at }))
    expect(yield* Fiber.join(ending)).toMatchObject({ change, commit, unsaved: false, url: null })
    yield* Fiber.join(asking)
  }).pipe(Effect.scoped, Effect.provide(layerOffice())) as Effect.Effect<void, unknown>)

it.live("who takes the folders of a reviewer away waits for what runs in them, and not for the one of the writer", () =>
  Effect.gen(function*() {
    yield* supervise
    const { change, commit } = yield* openChange("dates")
    const { caller, session } = yield* openReview(change, commit)
    yield* Effect.all([serveAs(caller, { change }), serveAs(writer("dates"), { change })], { concurrency: 2 })
    const store = yield* Store
    yield* store.transaction((tx) => tx.update("session", { id: session }, { state: "ended" }))
    yield* untilStopped(change, reviewSides)
    expect(yield* store.row("serve", { side: "branch" })).toMatchObject({ state: "stopped" })
    expect(yield* store.row("serve", { side: "change" })).toMatchObject({ state: "ready" })
    expect(yield* left).toHaveLength(1)
  }).pipe(Effect.scoped, Effect.provide(layerOffice())) as Effect.Effect<void, unknown>)

it.live("who ends one is told of that one, also when somebody asks for it again at once", () =>
  Effect.gen(function*() {
    // Here the test does what the supervisor does, so that nothing passes between the end and the next one
    const { change, commit } = yield* openChange("dates")
    const store = yield* Store
    const asking = yield* Effect.forkChild(Effect.ignore(serveAs(writer("dates"), { change })))
    const wanted = yield* until("dates", "change", ({ state }) => state === "wanted")
    yield* store.transaction((tx) => tx.update("serve", { change }, { state: "ready", commit, unsaved: false, port_base: 20_000 as never, ready_at: tx.at }))
    yield* Fiber.join(asking)
    const ending = yield* Effect.forkChild(serveAs(writer("dates"), { change, stop: true }))
    yield* until("dates", "change", ({ state }) => state === "stopping")
    yield* store.transaction((tx) => tx.put("serve", { ...wanted, asked_at: tx.at }))
    expect(yield* Fiber.join(ending)).toMatchObject({ change, commit, url: null })
  }).pipe(Effect.scoped, Effect.provide(layerOffice())) as Effect.Effect<void, unknown>)
