import { Context, Effect, Layer, Option } from "effect"
import { Place } from "../program/place.ts"
import type { Project } from "../program/place.ts"
import { layerRecords } from "../records/index.ts"
import { Records } from "../services/records.ts"
import { Store, Stores } from "../services/store.ts"

// What a project of this computer has: the owner may change the account of all of them in one call.

/** Whoever works inside of the project has its store open already. */
const isHere = Effect.fnUntraced(function*({ path }: Project) {
  const here = Option.getOrUndefined(yield* Effect.option((yield* Place).project))
  return here?.path === path
})

export const storeOf = Effect.fnUntraced(function*(project: Project) {
  const own = Option.getOrUndefined(yield* Effect.serviceOption(Store))
  return own !== undefined && (yield* isHere(project)) ? own : yield* (yield* Stores).open(project.path)
})

export const recordsOf = Effect.fnUntraced(function*(project: Project) {
  const own = Option.getOrUndefined(yield* Effect.serviceOption(Records))
  if (own !== undefined && (yield* isHere(project))) return own
  const place = Layer.succeed(Place, { ...yield* Place, project: Effect.succeed(project) })
  // Fresh: the ones of this project are built from the same layer, and Effect would give those again
  return Context.get(yield* Layer.build(Layer.provide(Layer.fresh(layerRecords), place)), Records)
})
