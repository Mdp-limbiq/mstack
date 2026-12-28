import { describe, expect, it } from "@effect/vitest"
import { Effect, Exit, Layer, Scope } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { layerPlatform } from "../../../test/support/platform.ts"
import { layerAdmissionAtRest, layerProcesses } from "../../core/admission/fixtures/at-rest.ts"
import { countTurn } from "../../core/admission/sessions.ts"
import { dutyId } from "../../core/schema/duties.ts"
import { AccountId, Positive } from "../../core/schema/ids.ts"
import type { FiberFile } from "../../core/services/fiber.ts"
import { Admission } from "../../core/services/admission.ts"
import type { Ask } from "../../core/services/admission.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { modulesIn } from "../../modules.ts"
import { AtWork } from "./at-work.ts"
import { share } from "./fibers/admission.ts"
import sessions from "./fibers/sessions.ts"
import { keepEvent } from "./fibers/turns.ts"
import { arrives, cto, dates, duty, openChange, turnEnds, world, writer } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"

const main = AccountId.make("main")

const takes = (places: number) =>
  Effect.flatMap(MachineStore, (machine) => machine.transaction((tx) => tx.update("account_state", { account: main }, { places })))

/** The turns of `main` that count now, in the whole computer. */
const counted = Effect.map(Effect.flatMap(MachineStore, (machine) => machine.rows("lease", { holder: "calls its model" })), (rows) => rows.length)

/** A turn of another project, until the test ends it. */
const ofAnother = Effect.gen(function*() {
  const scope = yield* Scope.make()
  yield* Scope.provide(countTurn({ pid: 7, startedAt: "yesterday" }, main), scope)
  return Scope.close(scope, Exit.void)
})

const office = (options: Parameters<typeof world>[0]) => {
  const { layer, ...rest } = world(options)
  // Its own admission, in a computer at rest
  const admission = layerAdmissionAtRest.pipe(Layer.provideMerge(layer))
  return { ...rest, layer: Layer.mergeAll(admission, layerPlatform({ home: "/a" }), layerProcesses) }
}

const seen = Effect.flatMap(Store, (store) =>
  store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: Positive.make(7), pid_started_at: "today", seen_at: tx.at })))

describe("the fiber `admission`", () => {
  it("is found by its name, and rests while the project is paused", async () => {
    const one = (await modulesIn("dsh/supervisor/fibers"))["admission"]!.default as FiberFile
    expect(one).toMatchObject({ name: "admission" })
    expect(one.while_paused).toBeUndefined()
  })

  it.effect("gives a turn when another project frees its place, with nothing written in this one", () => {
    const { asked, layer } = office({ opens: true, owed: [duty] })
    return Effect.gen(function*() {
      yield* setClock()
      yield* seen
      yield* takes(1)
      const store = yield* Store
      yield* arrives("The request is confirmed")
      const back = yield* ofAnother
      yield* Effect.forkScoped(sessions.run)
      yield* store.waitFor(store.row("duty_state", { duty: duty.id, waits_for: "account" }))
      yield* Effect.forkScoped(share)
      yield* pass("6 seconds")
      expect(asked).toEqual([])
      yield* back
      yield* store.waitFor(store.row("session", { address: cto, state: "busy" }))
      expect(asked[0]).toBe("open")
      expect(yield* store.row("duty_state", { duty: duty.id })).toMatchObject({ waits_for: null, attempt: 0 })
      expect(yield* store.rows("event", { kind: "duty.waited" })).toMatchObject([{ data: { waits_for: "account", seconds: 6 } }])
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("asks for the place of a turn with what the first of its duties unblocks, and its order", () => {
    const later = { ...duty, id: dutyId({ kind: "take-request", subject: "2026-12-22-precios", address: cto }), subject: "2026-12-22-precios" }
    const { layer } = office({ opens: true, owed: [{ ...duty, unblocks: 2, order: 7 }, { ...later, unblocks: 0, order: 1 }] })
    const asked: Array<Ask> = []
    const listens = Layer.effect(Admission, Effect.map(Admission, (its) => ({ ...its, take: (ask: Ask) => (asked.push(ask), its.take(ask)) })))
    return Effect.gen(function*() {
      yield* setClock()
      yield* arrives("The request is confirmed")
      yield* giveAll
      expect(asked).toEqual([{ purpose: "session", account: main, class: 1, who: cto, unblocks: 2, order: 7 }])
    }).pipe(Effect.scoped, Effect.provide(listens.pipe(Layer.provideMerge(layer))))
  })

  it.effect("lends the place of a writer while it waits for its checks", () => {
    const { layer } = office({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      yield* openChange
      const store = yield* Store
      const machine = yield* MachineStore
      yield* arrives("Write it", "yes", { address: writer })
      yield* giveAll
      yield* Effect.forkScoped(share)
      const until = (count: number) => machine.waitFor(Effect.map(counted, (now) => now === count ? true : undefined))
      yield* until(1)
      yield* store.transaction((tx) => tx.update("session", { change: dates }, { state: "waiting" }))
      yield* until(0)
      // It is still in the memory of the computer
      expect(yield* machine.rows("slot")).toHaveLength(1)
      yield* store.transaction((tx) => tx.update("session", { change: dates }, { state: "busy" }))
      yield* until(1)
      yield* turnEnds(writer, { _tag: "Ended" })
      yield* until(0)
      expect(yield* machine.rows("slot")).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("counts a turn that dsh began by itself, until it ends", () => {
    const { layer } = office({ opens: true })
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const machine = yield* MachineStore
      yield* arrives("hello")
      yield* giveAll
      yield* turnEnds(cto, { _tag: "Ended" })
      yield* Effect.forkScoped(share)
      const until = (count: number) => machine.waitFor(Effect.map(counted, (now) => now === count ? true : undefined))
      yield* until(0)
      const { id } = (yield* store.row("session", { address: cto }))!
      yield* keepEvent({ _tag: "TurnStarted", session: id, turn: 2 })
      yield* until(1)
      yield* turnEnds(cto, { _tag: "Ended" })
      yield* until(0)
    }).pipe(Effect.scoped, Effect.provide(layer))
  })

  it.effect("closes the sessions at rest when the memory has been short for two minutes, after the products", () => {
    const { layer, open } = office({ opens: true })
    const tight = { now: false }
    const withMemory = Layer.effect(Admission, Effect.map(Admission, (its) => ({ ...its, tight: Effect.sync(() => tight.now) })))
    return Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* arrives("hello")
      yield* giveAll
      yield* turnEnds(cto, { _tag: "Ended" })
      yield* store.transaction((tx) =>
        tx.insert("serve", {
          change: dates, side: "change", state: "ready", commit: "a".repeat(40) as never, unsaved: false, port_base: 23450 as never, pid: Positive.make(7), pid_started_at: "today",
          log_path: null, asked_by: writer, asked_at: tx.at, ready_at: tx.at, ended_at: null, end_reason: null
        }))
      yield* Effect.forkScoped(share)
      yield* pass("20 seconds")
      expect(open.size).toBe(1)
      tight.now = true
      yield* pass("20 seconds")
      expect(open.size).toBe(1)
      yield* store.transaction((tx) => tx.update("serve", {}, { state: "stopped" }))
      const { goals } = yield* AtWork
      const { id } = (yield* store.row("session", { address: cto }))!
      // The next round of its goal is about to begin
      goals.set(id, [])
      yield* pass("20 seconds")
      expect(open.size).toBe(1)
      goals.delete(id)
      yield* pass("20 seconds")
      expect(open.size).toBe(0)
      expect(yield* store.rows("session")).toMatchObject([{ address: cto, state: "idle" }])
    }).pipe(Effect.scoped, Effect.provide(withMemory.pipe(Layer.provideMerge(layer))))
  })
})

