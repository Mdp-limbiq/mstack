import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Queue } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { layerRecords } from "../../../test/support/records.ts"
import { layerStore } from "../../../test/support/store.ts"
import { defaultMstackYaml } from "../../../test/support/world.ts"
import { targetText } from "../../core/architectures/fixtures/method.ts"
import { Place } from "../../core/program/place.ts"
import { Address } from "../../core/schema/address.ts"
import { printYaml } from "../../core/schema/codec.ts"
import { Time } from "../../core/schema/ids.ts"
import { Jobs, Schedules } from "../../core/services/host.ts"
import { Git } from "../../core/services/platform.ts"
import { Store } from "../../core/services/store.ts"
import { sessionOf } from "../../core/stages/fixtures/team.ts"
import { Dsh } from "../roles/dsh.ts"
import infrastructure, { keepDays } from "./fibers/infrastructure.ts"

// When production is read. What the reading does is in src/core/infrastructure.

const target = { "architecture/target.md": targetText({ rev: 1, from: "2026-12-20-target", stage: null }) }

const world = (options: Parameters<typeof layerRecords>[0]) =>
  Layer.mergeAll(
    layerStore,
    layerRecords(options),
    Layer.mock(Place)({ folder: "", mstackHome: "", env: {} }),
    Layer.mock(Git)({}),
    Layer.mock(Dsh)({ logger: { error: (text: string) => { throw new Error(text) } } } as never)
  )

/** The fiber, with the names of the jobs that it starts. The job itself is not run: `ends` writes what it leaves. */
const started = Effect.gen(function*() {
  const names = yield* Queue.unbounded<string>()
  const jobs = Layer.mock(Jobs)({
    start: (name) => Effect.as(Queue.offer(names, name), { id: name, name, started_at: Time.make("2026-12-23T12:00:00.000Z") })
  })
  const fiber = yield* Effect.forkChild((infrastructure.run as Effect.Effect<unknown, unknown, any>).pipe(Effect.provide(jobs)))
  // If it fails, that is the end of the test and not a wait for ever
  const next = Effect.raceFirst(Queue.take(names), Effect.andThen(Fiber.join(fiber), Effect.die("it came to its end")))
  return { next, size: Queue.size(names), stop: Fiber.interrupt(fiber) }
})
const ends = Effect.flatMap(Store, (store) =>
  store.transaction((tx) => Effect.flatMap(tx.intend({ kind: "infrastructure", subject: "read", data: {} }), (id) => tx.settle(id))))

describe("production is read", () => {
  it.effect("at the hours of the target, and once at the start when one passed with the computer off", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-21T09:30:00.000Z")
      yield* ends
      // It was off on Monday the 28th, and it starts on Wednesday
      yield* setClock("2026-12-30T12:00:00.000Z")
      const { next, size, stop } = yield* started
      expect(yield* next).toBe("infrastructure read")
      yield* ends
      yield* pass("5 minutes")
      expect(yield* size).toBe(0)
      yield* setClock("2027-01-04T09:00:00.000Z")
      expect(yield* next).toBe("infrastructure read")
      yield* stop
    }).pipe(Effect.provide(world({ files: target }))))

  it.effect("with no target, at the hours of `mstack.yaml`", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T12:00:00.000Z")
      yield* ends
      const { next, size, stop } = yield* started
      yield* pass("5 minutes")
      expect(yield* size).toBe(0)
      yield* setClock("2026-12-24T06:00:00.000Z")
      expect(yield* next).toBe("infrastructure read")
      yield* stop
    }).pipe(Effect.provide(world({ mstackYaml: { ...defaultMstackYaml, infrastructure_read_at: { cron: "0 6 * * *", time_zone: "UTC" } } }))))

  it.effect("with neither, once in each start", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T12:00:00.000Z")
      yield* ends
      const { next, size, stop } = yield* started
      expect(yield* next).toBe("infrastructure read")
      yield* pass("3 days")
      expect(yield* size).toBe(0)
      yield* stop
    }).pipe(Effect.provide(world({}))))
})

describe("the days of the credentials", () => {
  const credential = (name: string, due: string) => ({
    name, what: "runtime-secret", environment: "production", created_by: "owner", lives_in: "The store of the provider", used_by: ["api"],
    can: "Read every invoice", rotation: { due, how: "runbooks/rotate.md" }, revoke: { by: "owner", how: "The page of the store" }, logged_in: "The log of the store"
  })
  const credentials = [credential("OLD_KEY", "2026-12-20"), credential("NOW_KEY", "2026-12-23"), credential("MAIL_KEY", "2026-12-24"), credential("DATABASE_URL", "2027-03-01")]
  const files = { "infrastructure/credentials.yaml": printYaml({ format: "2.0", rev: 1, credentials, tools: [], test_keys: null }) }

  it.effect("that are to come are given to dsh once somebody worked there, and again on another day", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T12:00:00.000Z")
      const set: Array<ReadonlyArray<string>> = []
      const schedules = Layer.mock(Schedules)({ setDays: (days) => Effect.sync(() => void set.push(days)) })
      const kept = { from: undefined }
      const keeps = keepDays(kept).pipe(Effect.provide(schedules))
      yield* keeps
      expect(set).toEqual([])
      yield* sessionOf(Address.make("general-cto"))
      yield* Effect.flatMap(Store, (store) => store.transaction((tx) => Effect.flatMap(tx.rows("session"), ([one]) => tx.update("session", { id: one!.id }, { dsh_session: one!.id }))))
      yield* keeps
      yield* keeps
      expect(set).toEqual([["2026-12-24", "2027-03-01"]])
      yield* setClock("2026-12-24T00:00:00.000Z")
      yield* keeps
      expect(set.slice(1)).toEqual([["2027-03-01"]])
    }).pipe(Effect.provide(world({ files }))))
})
