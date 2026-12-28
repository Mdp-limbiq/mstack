import type { Context as Cordis } from "@deepseek-ai/cordis"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, SubscriptionRef } from "effect"
import { randomUUID } from "node:crypto"
import { Uuid } from "../../core/schema/ids.ts"
import { Goals } from "../../core/services/host.ts"
import { Dsh } from "../roles/dsh.ts"
import { AtWork, layerAtWork } from "./at-work.ts"
import type { Mode } from "./at-work.ts"
import { duty } from "./fixtures/world.ts"
import { layerGoals } from "./goals.ts"

type BeforeStep = (step: object, next: () => Promise<string>) => Promise<unknown>

/** dsh, as far as it asks before each step of a turn. */
const world = () => {
  const session = Uuid.make(randomUUID())
  const asks: Array<BeforeStep> = []
  const dsh = Layer.succeed(Dsh, {
    get: () => undefined,
    on: (event: string, does: BeforeStep) => {
      if (event === "agent/pre-step") asks.push(does)
    }
  } as unknown as Cordis)
  const step = (kind: "goal" | "user", round: number) => () =>
    asks[0]!({ agent: { id: session }, turn: 2, messages: [{ source: { kind, round } }] }, () => Promise.resolve("it asks the model"))
  return { session, step, layer: layerGoals.pipe(Layer.provide(dsh), Layer.provideMerge(layerAtWork)) }
}
const rejected = { kind: "reject" }

describe("a round of a goal", () => {
  it.live("begins only when what the turn before it did is known, and only if something is still owed", () => {
    const { layer, session, step } = world()
    return Effect.gen(function*() {
      yield* Goals
      const { goals, refused, started } = yield* AtWork
      goals.set(session, [duty])
      const asked: Array<unknown> = []
      const round = Effect.runPromise(Effect.promise(step("goal", 1))).then((answer) => asked.push(answer))
      yield* Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve)))
      expect(asked).toEqual([])
      // The duty was done in that turn, so its goal is gone when the store has all of it
      goals.delete(session)
      yield* started(session, 2)
      yield* Effect.promise(() => round)
      expect(asked).toEqual([rejected])
      expect(refused.has(session)).toBe(true)
    }).pipe(Effect.provide(layer))
  })

  it.live("goes on while it is owed, and not in a pause. What is not a round is never refused", () => {
    const { layer, session, step } = world()
    return Effect.gen(function*() {
      yield* Goals
      const { goals, mode, refused, started } = yield* AtWork
      yield* started(session, 2)
      expect(yield* Effect.promise(step("user", 0))).toBe("it asks the model")
      expect(yield* Effect.promise(step("goal", 0))).toBe("it asks the model")
      goals.set(session, [duty])
      expect(yield* Effect.promise(step("goal", 1))).toBe("it asks the model")
      expect(refused.size).toBe(0)
      yield* SubscriptionRef.set(mode, "pause" satisfies Mode)
      expect(yield* Effect.promise(step("goal", 1))).toEqual(rejected)
    }).pipe(Effect.provide(layer))
  })
})
