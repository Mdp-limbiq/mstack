import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { randomUUID } from "node:crypto"
import { pass, setClock } from "../../../test/support/clock.ts"
import { Computer, layerPlatform } from "../../../test/support/platform.ts"
import { layerRecords } from "../../../test/support/records.ts"
import { layerStore } from "../../../test/support/store.ts"
import { Place } from "../../core/program/place.ts"
import type { Address } from "../../core/schema/address.ts"
import { printYaml } from "../../core/schema/codec.ts"
import type { WaitsFor } from "../../core/schema/duties.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import type { Uuid } from "../../core/schema/ids.ts"
import { Duties } from "../../core/services/duties.ts"
import type { OwedNow } from "../../core/services/duties.ts"
import type { FiberFile } from "../../core/services/fiber.ts"
import { Files, Git } from "../../core/services/platform.ts"
import { Stages } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import { modulesIn } from "../../modules.ts"
import { goesOn, stayAwake } from "./fibers/awake.ts"

type Owes = Pick<OwedNow, "address" | "passed_to" | "waits_for">
const owes = (address: string, waits_for: WaitsFor | null = null, passed_to: string | null = null): Owes => ({
  address: address as Address,
  waits_for,
  passed_to: passed_to as Address | null
})

const world = (files: Readonly<Record<string, string>> = {}) => {
  const now = {
    owed: [] as ReadonlyArray<Owes>,
    stages: [] as ReadonlyArray<{ readonly stage: string; readonly facts: object }>,
    isBroken: false,
    machine: undefined as string | undefined
  }
  const layer = Layer.mergeAll(
    layerPlatform({ home: "/a" }),
    layerRecords({ files }),
    layerStore,
    Layer.mock(Place)({ folder: "/a", mstackHome: "/a/.mstack", env: {}, project: Effect.succeed({ name: "facturas", path: "/a" } as never) }),
    Layer.mock(Git)({ resolve: () => Effect.succeed("a".repeat(40) as never) }),
    Layer.mock(Files)({ readIfThere: () => Effect.sync(() => now.machine) }),
    Layer.mock(Stages)({ open: Effect.sync(() => now.stages as never) }),
    Layer.mock(Duties)({
      now: Effect.suspend(() => now.isBroken ? Effect.fail(new Unavailable({ needs: "the records", says: "git is busy" })) : Effect.succeed(now.owed as never))
    })
  )
  return { now, layer }
}

const start = Effect.gen(function*() {
  yield* setClock()
  const its = yield* Effect.forkChild(stayAwake)
  yield* TestClock.adjust(0)
  const { awake } = yield* Computer
  /** After the next look. */
  return { its, isAwake: Effect.map(pass("30 seconds"), () => awake().length === 1) }
})

describe("what goes on with nobody at the computer", () => {
  it("is what waits for nothing, or for something that comes back by itself", () => {
    for (const waits of [null, "memory", "check slot", "account", "limit"] as const) expect(goesOn(owes("writer/a", waits))).toBe(true)
    // Who has to reply, and the checks, are looked at by themselves
    for (const waits of ["owner", "reply", "check", "cto"] as const) expect(goesOn(owes("general-cto", waits))).toBe(false)
    expect(goesOn(owes("controller"))).toBe(false)
    expect(goesOn(owes("writer/a", "cto", "general-cto"))).toBe(true)
    expect(goesOn(owes("general-cto", "cto", "controller"))).toBe(false)
  })
})

describe("the fiber `awake`", () => {
  it("is found by its name, and rests while the project is paused", async () => {
    const one = (await modulesIn("dsh/supervisor/fibers"))["awake"]!.default as FiberFile
    expect(one).toMatchObject({ name: "awake" })
    expect(one.while_paused).toBeUndefined()
  })

  it.effect("holds the Mac for the two hours until an account comes back, and then for the work, and lets it go when only the owner is left", () => {
    const { layer, now } = world()
    return Effect.gen(function*() {
      const { awake } = yield* Computer
      now.owed = [owes("writer/dates", "account"), owes("general-cto", "reply"), owes("controller")]
      const { isAwake } = yield* start
      expect(awake()).toHaveLength(1)
      for (let minutes = 0; minutes < 120; minutes += 10) {
        yield* pass("10 minutes")
        expect(awake()).toHaveLength(1)
      }
      now.owed = [owes("writer/dates")]
      expect(yield* isAwake).toBe(true)
      now.owed = [owes("general-cto", "owner"), owes("controller")]
      expect(yield* isAwake).toBe(false)
      now.owed = []
      expect(yield* isAwake).toBe(false)
    }).pipe(Effect.provide(layer))
  })

  it.effect("lets it sleep on its battery, and when the owner turned it off", () => {
    const { layer, now } = world()
    return Effect.gen(function*() {
      const computer = yield* Computer
      now.owed = [owes("writer/dates")]
      const { isAwake } = yield* start
      yield* computer.set({ pluggedIn: false })
      expect(yield* isAwake).toBe(false)
      yield* computer.set({ pluggedIn: true })
      expect(yield* isAwake).toBe(true)
      now.machine = "format: \"2.0\"\nkeep_awake: false\n"
      expect(yield* isAwake).toBe(false)
      now.machine = "format: \"2.0\"\n"
      expect(yield* isAwake).toBe(true)
      // `setup` says that it is wrong. Here the work goes on
      now.machine = "keep_awake: perhaps\n"
      expect(yield* isAwake).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.effect("counts what the supervisor does by itself: checks, merges, turns with no duty and what arrived", () => {
    const { layer, now } = world()
    return Effect.gen(function*() {
      const store = yield* Store
      const { isAwake } = yield* start
      expect(yield* isAwake).toBe(false)
      for (const [stage, full] of [["checking", "none"], ["queued", "passed"], ["reviewing", "running"]] as const) {
        now.stages = [{ stage, facts: { quick: "passed", full } }]
        expect(yield* isAwake).toBe(true)
        now.stages = [{ stage: "reviewing", facts: { quick: "passed", full: "passed" } }]
        expect(yield* isAwake).toBe(false)
      }
      const message = randomUUID() as Uuid
      const arrived = (address: string, wakes: "yes" | "no") =>
        store.transaction((tx) =>
          tx.put("inbox", {
            message, address: address as Address, kind: "reply", subject: "a" as never, from_address: "general-cto" as never, reply_to: null, wakes, state: "waiting",
            given_to: null, attempts: 0, body_path: "x" as never, body_sha256: "a".repeat(64) as never, at: tx.at
          }))
      yield* arrived("controller", "yes")
      yield* arrived("line-cto/web", "no")
      expect(yield* isAwake).toBe(false)
      yield* arrived("line-cto/web", "yes")
      expect(yield* isAwake).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.effect("counts an item that is prepared and waits for room", () => {
    const item = (id: string, over: object = {}) => ({
      [`backlog/${id}.md`]: `---\n${printYaml({
        format: "2.0", rev: 1, id, line: "web", milestone: "m1", priority: 1, state: "open", request: "upkeep", after: [], blocked_by: null,
        serves: "The request", opens: "itself", kind: "fix", goal: "a", left_out: "b", proof: "c", touches: ["src/a.ts"], marked_at: "a".repeat(40), ...over
      })}---\n# ${id} is missing\n`
    })
    const awakeWith = (files: Readonly<Record<string, string>>) =>
      Effect.gen(function*() {
        return yield* (yield* start).isAwake
      }).pipe(Effect.provide(world(files).layer))
    return Effect.gen(function*() {
      expect(yield* awakeWith(item("WEB-001"))).toBe(true)
      expect(yield* awakeWith(item("WEB-001", { opens: "cto" }))).toBe(false)
      // The supervisor does not open it either
      expect(yield* awakeWith(item("WEB-001", { goal: undefined }))).toBe(false)
      expect(yield* awakeWith({ ...item("WEB-001", { after: ["WEB-002"] }), ...item("WEB-002", { state: "proposed" }) })).toBe(false)
    })
  })

  it.effect("stays as it was while nobody can say what is owed, and lets go when it ends", () => {
    const { layer, now } = world()
    return Effect.gen(function*() {
      const { awake } = yield* Computer
      now.owed = [owes("writer/dates")]
      const { isAwake, its } = yield* start
      now.isBroken = true
      expect(yield* isAwake).toBe(true)
      now.isBroken = false
      now.owed = []
      expect(yield* isAwake).toBe(false)
      now.isBroken = true
      expect(yield* isAwake).toBe(false)
      now.isBroken = false
      now.owed = [owes("writer/dates")]
      expect(yield* isAwake).toBe(true)
      yield* Fiber.interrupt(its)
      expect(awake()).toEqual([])
    }).pipe(Effect.provide(layer))
  })
})
