import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Fiber, Scope } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { Address } from "../schema/address.ts"
import type { PriorityClass } from "../schema/duties.ts"
import { MachineStore } from "../services/store.ts"
import { checks, gibibyte, layerOffice, main, Office, takes, turn } from "./fixtures/office.ts"
import type { Team } from "./fixtures/office.ts"
import type { Rank } from "../services/admission.ts"
import { readComputer } from "./computer.ts"
import { turnCanStart, waitsForPlace } from "./sessions.ts"

// Who goes first when it does not fit.

const waiting = Effect.flatMap(MachineStore, (machine) => machine.rows("waiting", {}, { order: ["project", "purpose"] }))

/** Runs of the checks that last until the test says so, and in which order they began. */
const queue = Effect.gen(function*() {
  const began: Array<string> = []
  const running: Array<Scope.Closeable> = []
  const ask = (name: string, team: Team, its?: PriorityClass, rank: Rank = {}) =>
    Effect.gen(function*() {
      const scope = yield* Scope.make()
      yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void))
      const fiber = yield* Effect.forkChild(Scope.provide(team.wait({ ...checks(its), ...rank }), scope).pipe(Effect.tap(() => {
        began.push(name)
        running.push(scope)
        return Effect.void
      })))
      // It is in the line before anybody else asks
      yield* pass("1 second")
      return fiber
    })
  /** The one that runs ends, and the next one has time to see it. */
  const next = Effect.suspend(() => Scope.close(running.shift()!, Exit.void)).pipe(Effect.andThen(pass("4 seconds")))
  return { ask, began, next }
})

const oneRun = layerOffice({ load: { cores: 10, lastMinute: 1 } })

describe("the line", () => {
  it.effect("goes by class, whichever the project, and then by who asked first", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const one = yield* team("facturas")
      const { ask, began, next } = yield* queue
      for (const [name, its] of [["running", 5], ["full", 5], ["another full", 5], ["quick", 3], ["of a batch", 2]] as const) yield* ask(name, one, its)
      expect(yield* waiting).toMatchObject([{ project: "facturas", purpose: "check", class: 2, since: "2026-12-23T12:00:01.000Z" }])
      for (let run = 0; run < 4; run++) yield* next
      expect(began).toEqual(["running", "of a batch", "quick", "full", "another full"])
      expect(yield* waiting).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(oneRun)))

  it.effect("projects take turns: the place that is freed is of the one that got one longest ago", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b, c] = [yield* team("a"), yield* team("b"), yield* team("c")]
      const { ask, began, next } = yield* queue
      // The one that has many asked for all of them first
      for (const name of ["a1", "a2", "a3", "a4"]) yield* ask(name, a)
      for (const name of ["b1", "b2"]) yield* ask(name, b)
      yield* ask("c1", c)
      for (let run = 0; run < 6; run++) yield* next
      expect(began).toEqual(["a1", "b1", "c1", "a2", "b2", "a3", "a4"])
    }).pipe(Effect.scoped, Effect.provide(oneRun)))

  it.effect("inside a class, what unblocks most items goes first, then the order of the backlog, and then who asked first", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      const { ask, began, next } = yield* queue
      yield* ask("running", a)
      yield* ask("no item", a)
      yield* ask("item 20", a, 5, { order: 20 })
      yield* ask("item 10", a, 5, { order: 10 })
      yield* ask("item 30, for one", a, 5, { unblocks: 1, order: 30 })
      yield* ask("item 40, for three", a, 5, { unblocks: 3, order: 40 })
      // Between projects they take turns before that
      yield* ask("of another project", b)
      for (let run = 0; run < 6; run++) yield* next
      expect(began).toEqual(["running", "of another project", "item 40, for three", "item 30, for one", "item 10", "item 20", "no item"])
    }).pipe(Effect.scoped, Effect.provide(oneRun)))

  it.effect("nobody takes a place while another project waits for it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      const { ask, began } = yield* queue
      const place = yield* Scope.make()
      yield* Scope.provide(a.take(checks()), place)
      yield* ask("b1", b)
      yield* Scope.close(place, Exit.void)
      // It is free now, and who had it asks for it before the other one looks
      const error = yield* Effect.flip(Effect.scoped(a.take(checks())))
      expect(error).toMatchObject({ _tag: "NotYet", waits_for: "check slot", says: "it is the turn of b" })
      yield* pass("2 seconds")
      expect(began).toEqual(["b1"])
    }).pipe(Effect.scoped, Effect.provide(oneRun)))

  it.effect("what waited 15 minutes goes up one class, so what is new does not hold it for ever", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const one = yield* team("facturas")
      const { ask, began, next } = yield* queue
      yield* ask("running", one)
      yield* ask("full", one, 5)
      yield* pass("20 minutes")
      yield* ask("repair", one, 4)
      yield* ask("quick", one, 3)
      for (let run = 0; run < 3; run++) yield* next
      expect(began).toEqual(["running", "quick", "full", "repair"])
    }).pipe(Effect.scoped, Effect.provide(oneRun)))

  it.effect("whoever stops waiting, or dies, holds nobody and leaves no row", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      const { ask, began, next } = yield* queue
      yield* ask("running", a)
      const stopped = yield* ask("stopped", b, 2)
      yield* Fiber.interrupt(stopped)
      expect(yield* waiting).toEqual([])
      // As a process that is killed: its row stays, and nobody says any more that it waits
      const machine = yield* MachineStore
      const killed = yield* ask("killed", b, 2)
      const rows = yield* machine.rows("lease")
      const row = yield* waiting
      yield* Fiber.interrupt(killed)
      yield* machine.transaction((tx) => Effect.andThen(Effect.forEach(rows, (one) => tx.put("lease", one)), tx.put("waiting", row[0]!)))
      yield* ask("a2", a)
      yield* next
      expect(began).toEqual(["running"])
      yield* pass("30 seconds")
      expect(began).toEqual(["running", "a2"])
      expect(yield* waiting).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(oneRun)))
})

describe("the turns of an account", () => {
  const refused = (team: Team, its: PriorityClass, account = main) => Effect.flip(Effect.scoped(team.take(turn(its, account))))

  it.effect("go to the other project when one has just had its own, and to what the owner waits for before", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      const place = yield* Scope.make()
      yield* Scope.provide(a.take(turn()), place)
      yield* refused(a, 6)
      yield* pass("1 second")
      yield* refused(b, 6)
      expect(yield* waiting).toMatchObject([{ project: "a", purpose: "session" }, { project: "b", purpose: "session" }])
      yield* Scope.close(place, Exit.void)
      expect(yield* refused(a, 6)).toMatchObject({ waits_for: "account", says: "it is the turn of b" })
      // The owner waits for this one
      yield* Effect.scoped(a.take(turn(1)))
      yield* Effect.scoped(b.take(turn(6)))
      yield* Effect.scoped(a.take(turn(6)))
      expect(yield* waiting).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("keep the time that they waited when another one of their project gets its place", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [x, y] = [yield* team("x"), yield* team("y")]
      const of = (name: string, its: PriorityClass = 6) => ({ ...turn(its), who: Address.make(name) })
      const asks = (name: string, its?: PriorityClass) => Effect.flip(Effect.scoped(x.take(of(name, its))))
      const place = yield* Scope.make()
      yield* Scope.provide(y.take(turn()), place)
      for (let looks = 0; looks < 300; looks++) {
        yield* asks("writer/dates")
        yield* asks("writer/totals")
        yield* pass("10 seconds")
      }
      yield* Scope.close(place, Exit.void)
      yield* x.take(of("writer/dates"))
      yield* asks("writer/totals")
      yield* asks("line-cto/web")
      expect(yield* x.run(waitsForPlace)).toMatchObject([
        { who: "writer/totals", class: 6, since: "2026-12-23T12:00:00.000Z" },
        { who: "line-cto/web", class: 6, since: "2026-12-23T12:50:00.000Z" }
      ])
      // What it owes now is of another class, and it is still the same one that waits
      yield* asks("writer/totals", 4)
      expect(yield* x.run(waitsForPlace)).toMatchObject([{ who: "writer/totals", class: 4, since: "2026-12-23T12:00:00.000Z" }, { class: 6 }])
      yield* pass("30 seconds")
      expect(yield* x.run(waitsForPlace)).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("go up with their wait between the ones of their own project too", () =>
    Effect.gen(function*() {
      yield* setClock()
      const x = yield* (yield* Office).team("x")
      const of = (name: string, its: PriorityClass) => ({ ...turn(its), who: Address.make(name) })
      const other = yield* Scope.make()
      yield* Scope.provide(x.take(turn()), other)
      let [place, minutes] = [other, 0]
      const old = x.take(of("writer/old", 6)).pipe(Effect.as(true), Effect.catchTag("NotYet", () => Effect.succeed(false)))
      const waits = Effect.gen(function*() {
        // Each five minutes the place is free, and one of a higher class asks before it
        if (minutes % 5 === 0) {
          yield* Scope.close(place, Exit.void)
          place = yield* Scope.make()
          yield* Effect.ignore(Scope.provide(x.take(of(`reviewer/c-${minutes}`, 3)), place))
        }
        return yield* old
      })
      while (!(yield* waits) && minutes < 300) {
        yield* pass("20 seconds")
        yield* old
        yield* pass("20 seconds")
        yield* old
        yield* pass("20 seconds")
        minutes += 1
      }
      expect(minutes).toBe(45)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("of another account do not wait for these", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      yield* a.take(turn())
      yield* refused(a, 1)
      yield* b.take(turn(6, "second" as never))
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("the supervisor knows when one of its project can start, without taking it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      const can = (one: Team) => Effect.flatMap(readComputer, (computer) => one.run(turnCanStart(computer)))
      expect(yield* can(a)).toBe(false)
      const place = yield* Scope.make()
      yield* Scope.provide(a.take(turn()), place)
      yield* refused(a, 6)
      yield* refused(b, 6)
      expect([yield* can(a), yield* can(b)]).toEqual([false, false])
      yield* Scope.close(place, Exit.void)
      expect([yield* can(a), yield* can(b)]).toEqual([false, true])
      yield* set({ memory: { total: 48 * gibibyte, free: 0, pressure: "high" } })
      expect(yield* can(b)).toBe(false)
      yield* takes(2)
      yield* set({ memory: { total: 48 * gibibyte, free: 0, pressure: "some" } })
      expect(yield* can(b)).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("each wait has its reason, and since when, for `status`", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [a, b] = [yield* team("a"), yield* team("b")]
      yield* a.take(turn())
      yield* a.take(checks())
      yield* refused(b, 3)
      yield* pass("10 seconds")
      yield* refused(b, 3)
      const { ask } = yield* queue
      yield* ask("b1", b, 5)
      expect(yield* b.run(waitsForPlace)).toEqual([
        { purpose: "session", account: main, who: null, class: 3, since: "2026-12-23T12:00:00.000Z", waits_for: "account", says: "main has 1 at work, and it takes 1 at once" },
        { purpose: "check", account: null, who: null, class: 5, since: "2026-12-23T12:00:10.000Z", waits_for: "check slot", says: "the checks of a are running, and another run starts 3 min after the last one" }
      ])
      expect(yield* a.run(waitsForPlace)).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))
})
