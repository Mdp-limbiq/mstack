import { describe, expect, it } from "@effect/vitest"
import { Deferred, Effect, Fiber, Layer, Queue } from "effect"
import { layerStore } from "../../../test/support/store.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Time } from "../../core/schema/ids.ts"
import { Jobs } from "../../core/services/host.ts"
import { Stages } from "../../core/services/stages.ts"
import type { ChangeFacts, ChangeNow } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import { Checks } from "../../core/services/tree.ts"
import { startMissing } from "./fibers/checks.ts"
import merges from "./fibers/merges.ts"

/** Only what decides which checks are missing. */
const submitted = (commit: string, over: Partial<ChangeFacts> = {}) =>
  ({ facts: { last: { commit, conflict: null }, hasQuick: true, quick: "none", full: "none", level: "product", ...over } }) as unknown as ChangeNow

const world = (open: ReadonlyArray<ChangeNow>) => {
  const started: Array<string> = []
  const limit = { now: 10 }
  const layer = Layer.mergeAll(
    Layer.mock(Stages)({ open: Effect.succeed(open) }),
    Layer.mock(Checks)({}),
    Layer.mock(Jobs)({
      start: (name) =>
        started.length >= limit.now
          ? Effect.fail(new Unavailable({ needs: "dsh: a job", says: `background job limit reached for this owner (limit: ${limit.now})` }))
          : Effect.sync(() => (started.push(name), { id: name, name, started_at: Time.make("2026-12-23T12:00:00.000Z") }))
    })
  )
  return { layer, limit, started }
}

it.effect.each(["queued", "approving"] as const)("a merge that dsh has no room for is tried again, and the queue goes on (%s)", (stage) =>
  Effect.gen(function*() {
    const tried = yield* Queue.unbounded<string>()
    const room = { now: false }
    const started = yield* Deferred.make<string>()
    const layer = Layer.mergeAll(
      layerStore,
      Layer.mock(Stages)({ open: Effect.succeed([{ stage } as ChangeNow]) }),
      Layer.mock(Jobs)({
        start: (name) =>
          Effect.andThen(
            Queue.offer(tried, name),
            room.now
              ? Effect.as(Deferred.succeed(started, name), { id: name, name, started_at: Time.make("2026-12-23T12:00:00.000Z") })
              : Effect.fail(new Unavailable({ needs: "dsh: a job", says: "background job limit reached for this owner (limit: 10)" }))
          )
      })
    )
    yield* Effect.gen(function*() {
      const store = yield* Store
      const its = yield* Effect.forkChild(merges.run as Effect.Effect<unknown, Error, Store>)
      // If it fails, that is the end of the test and not a wait for ever
      const orItsEnd = <A>(wait: Effect.Effect<A>) => Effect.raceFirst(wait, Effect.andThen(Fiber.join(its), Effect.die("the queue came to its end")))
      yield* orItsEnd(Queue.take(tried))
      room.now = true
      // Another job ended
      yield* store.transaction((tx) => tx.event({ actor: "test", kind: "service.started", subject: "bus", data: { name: "bus" } }))
      expect(yield* orItsEnd(Deferred.await(started))).toBe("merge")
      yield* Fiber.interrupt(its)
    }).pipe(Effect.provide(layer))
  }))

describe("the checks that are missing", () => {
  it.effect("are the quick ones first, and the full ones when those passed", () => {
    const { layer, started } = world([
      submitted("a"),
      submitted("b", { quick: "passed" }),
      submitted("c", { quick: "failed" }),
      submitted("d", { hasQuick: false }),
      submitted("e", { quick: "passed", level: "experiment" }),
      submitted("f", { quick: "passed", full: "passed" }),
      // An experiment with no quick ones has nothing else that opens its review
      submitted("g", { hasQuick: false, level: "experiment" })
    ])
    return Effect.gen(function*() {
      yield* startMissing
      expect(started).toEqual(["check quick a", "check full b", "check full d", "check full g"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("start later when dsh has no room for one more job, and nothing fails", () => {
    const { layer, limit, started } = world(["a", "b", "c"].map((commit) => submitted(commit)))
    limit.now = 2
    return Effect.gen(function*() {
      yield* startMissing
      expect(started).toEqual(["check quick a", "check quick b"])
      limit.now = 10
      yield* startMissing
      expect(started).toContain("check quick c")
    }).pipe(Effect.provide(layer))
  })
})
