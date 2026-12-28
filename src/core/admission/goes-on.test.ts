import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Schedule } from "effect"
import type { Scope } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { Address } from "../schema/address.ts"
import { ChangeName, Commit, Line } from "../schema/ids.ts"
import { MachineStore } from "../services/store.ts"
import { checks, gibibyte, holding, layerOffice, Office, product, took, turn } from "./fixtures/office.ts"
import type { Team } from "./fixtures/office.ts"
import { waitsForPlace } from "./sessions.ts"

// Nobody waits for what ends only when somebody else goes on. A run of the checks and a turn end by themselves. A product
// ends with its change, and a change ends with its turns and its checks.

/** A budget of 4096 MiB, and cores for four runs. */
const smallMac = layerOffice({ memory: { total: 8 * gibibyte, free: 8 * gibibyte, pressure: "none" }, load: { cores: 24, lastMinute: 1 } })
const slots = Effect.flatMap(MachineStore, (machine) => machine.rows("slot"))
const whose = Effect.map(slots, (rows) => rows.map(({ project, purpose }) => `${purpose} of ${project}`).sort())
const notYet = (work: ReturnType<Team["take"]>) => Effect.flip(Effect.scoped(work))
const says = (team: Team) => Effect.map(team.run(waitsForPlace), (all) => all.map((one) => `${one.waits_for}: ${one.says}`))

/** In the line until it has its place, that it keeps until `back`. */
const waits = (work: Effect.Effect<unknown, unknown, Scope.Scope>) =>
  Effect.gen(function*() {
    const fiber = yield* Effect.forkChild(holding(work).pipe(Effect.orDie))
    yield* pass("1 second")
    return Effect.flatMap(Fiber.join(fiber), ({ back }) => back)
  })

const two = Effect.gen(function*() {
  yield* setClock()
  const { team } = yield* Office
  return { x: yield* team("x"), y: yield* team("y") }
})

describe("the checks", () => {
  it.effect("that do not fit beside a product run all the same, and hold no other project", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "check.measured", 3500)
      yield* y.take(product)
      const ofX = yield* waits(x.wait(checks(5)))
      expect(yield* whose).toEqual(["check of x", "serve of y"])
      // Over the budget only one run at a time
      const ofY = yield* waits(y.wait(checks(2)))
      expect(yield* says(y)).toEqual(["memory: 4524 MiB of 4096 are reserved, and it needs 1024"])
      yield* pass("1 hour")
      yield* ofX
      yield* pass("4 seconds")
      expect(yield* whose).toEqual(["check of y", "serve of y"])
      yield* ofY
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("of a change run beside the product of that change, however many products there are", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      for (const team of [x, x, y, y]) yield* team.take(product)
      yield* x.take(turn())
      yield* x.take(checks())
      expect(yield* notYet(y.take(checks()))).toMatchObject({ waits_for: "memory" })
    }).pipe(Effect.scoped, Effect.provide(smallMac)))
})

describe("the turns", () => {
  it.effect("begin when products and checks have all the memory, because those end by the turns", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      for (const team of [x, x, y, y]) yield* team.take(product)
      yield* y.take(checks())
      yield* x.take(turn())
    }).pipe(Effect.scoped, Effect.provide(smallMac)))
})

describe("a product", () => {
  it.effect("that fits starts, however much the checks of its project take", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "check.measured", 3500)
      yield* took(x, "serve.ended", 1500)
      // The two sides of a reviewer
      yield* x.take(product)
      yield* x.take(product)
      yield* y.take(product)
      expect(yield* notYet(x.take(product))).toMatchObject({ waits_for: "memory", says: "4024 MiB of 4096 are reserved, and it needs 1500" })
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("that takes most of the computer starts, and the products of the others wait for it with their reason", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "serve.ended", 3200)
      const ofX = yield* waits(x.wait(product))
      yield* waits(y.wait(product))
      expect(yield* whose).toEqual(["serve of x"])
      expect(yield* says(y)).toEqual(["memory: 3200 MiB of 4096 are reserved, and it needs 1024"])
      yield* ofX
      yield* pass("4 seconds")
      expect(yield* whose).toEqual(["serve of y"])
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("that alone takes more than all of it runs when no other product nor check does", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "serve.ended", 5000)
      yield* y.take(turn())
      const { back } = yield* holding(y.take(checks()))
      expect(yield* notYet(x.take(product))).toMatchObject({ waits_for: "memory" })
      yield* back
      yield* x.take(product)
      // And the checks of its change
      yield* x.take(checks())
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("that waits for other products to end does not hold one that fits", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "serve.ended", 3200)
      yield* y.take(product)
      yield* waits(x.wait(product))
      // The second side of the reviewer: without it the change of the first one does not end
      yield* y.take(product)
      expect(yield* says(x)).toEqual(["memory: 1024 MiB of 4096 are reserved, and it needs 3200"])
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("gets the memory that a run leaves, before the next run of another project", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "serve.ended", 3500)
      const first = yield* holding(y.take(checks()))
      yield* waits(x.wait(product))
      yield* first.back
      expect(yield* notYet(y.take(checks()))).toMatchObject({ waits_for: "memory", says: "a product of x goes first" })
      yield* pass("2 seconds")
      expect(yield* whose).toEqual(["serve of x"])
      yield* y.take(checks())
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("of the second side of a reviewer gets it too, when the computer has little memory left", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      const { port_base } = yield* x.take(product)
      yield* (yield* Office).set({ memory: { total: 8 * gibibyte, free: 0, pressure: "some" } })
      yield* pass("2 seconds")
      const first = yield* holding(y.take(checks()))
      yield* waits(x.wait({ ...product, beside: Effect.succeed(port_base!) }))
      yield* first.back
      expect(yield* notYet(y.take(checks()))).toMatchObject({ says: "a product of x goes first" })
      yield* pass("2 seconds")
      expect(yield* whose).toEqual(["serve of x", "serve of x"])
      yield* y.take(checks())
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("that fits beside the next run does not hold it", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      const z = yield* (yield* Office).team("z")
      yield* took(y, "check.measured", 3500)
      const first = yield* holding(y.take(checks()))
      yield* waits(x.wait(product))
      yield* first.back
      yield* z.take(checks())
      yield* pass("2 seconds")
      expect(yield* whose).toEqual(["check of z", "serve of x"])
    }).pipe(Effect.scoped, Effect.provide(smallMac)))
})

describe("one more change", () => {
  const openChange = (team: Team) =>
    team.store.transaction((tx) =>
      tx.insert("change", {
        name: ChangeName.make("dates"), item: null, line: Line.make("web"), kind: "fix", writer: Address.make("writer/dates"), opened_base: Commit.make("a".repeat(40)),
        into: null, swarm: false, state: "open", touches: "unknown", opened_at: tx.at, ended_at: null
      }))

  it.effect("has room when no product runs, however much its checks take", () =>
    Effect.gen(function*() {
      const { x } = yield* two
      yield* took(x, "check.measured", 4090)
      expect(yield* x.admission.roomForChange).toBe(true)
      yield* openChange(x)
      yield* x.take(turn())
      expect(yield* x.admission.roomForChange).toBe(true)
      yield* x.take(checks())
      expect(yield* x.admission.roomForChange).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(smallMac)))

  it.effect("has room when its project has none open, whatever products the others have", () =>
    Effect.gen(function*() {
      const { x, y } = yield* two
      yield* took(x, "check.measured", 3500)
      yield* y.take(product)
      expect(yield* x.admission.roomForChange).toBe(true)
      yield* openChange(x)
      expect(yield* x.admission.roomForChange).toBe(false)
      expect(yield* says(x)).toEqual(["memory: 1024 MiB of 4096 are reserved, and with its checks it needs 3520"])
    }).pipe(Effect.scoped, Effect.provide(smallMac)))
})

describe("two projects with three changes each", () => {
  /** A turn writes, its product starts and stays until the change ends, and then come the checks and the turn that reviews. */
  const change = (team: Team, ended: Array<string>) =>
    Effect.scoped(Effect.gen(function*() {
      const aTurn = Effect.scoped(Effect.andThen(
        team.take(turn()).pipe(Effect.retry({ while: ({ _tag }) => _tag === "NotYet", schedule: Schedule.spaced("5 seconds") })),
        Effect.sleep("3 minutes")
      ))
      yield* aTurn
      yield* team.wait(product)
      yield* Effect.scoped(Effect.andThen(team.wait(checks()), Effect.sleep("5 minutes")))
      yield* aTurn
      ended.push(team.me.startedAt.split(" ")[0]!)
    }))

  for (const ofChecks of [1024, 3500, 9000]) {
    for (const ofProduct of [1024, 3200, 5000]) {
      it.effect(`all end when the checks of one take ${ofChecks} MiB and its product ${ofProduct}`, () =>
        Effect.gen(function*() {
          const { x, y } = yield* two
          yield* took(x, "check.measured", ofChecks)
          yield* took(x, "serve.ended", ofProduct)
          const ended: Array<string> = []
          yield* Effect.forEach([x, y, x, y, x, y], (team) => Effect.forkScoped(change(team, ended)))
          for (let hours = 0; hours < 6; hours++) yield* pass("1 hour")
          expect(ended.sort()).toEqual(["x", "x", "x", "y", "y", "y"])
          expect(yield* slots).toEqual([])
        }).pipe(Effect.scoped, Effect.provide(smallMac)), 30_000)
    }
  }
})
