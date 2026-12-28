import { Effect, Layer } from "effect"
import { Place } from "../../src/core/program/place.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { Workspaces } from "../../src/core/services/workspaces.ts"
import { layerWorkspaces as layerReal } from "../../src/core/workspaces/index.ts"
import { cutHere } from "./cut-here.ts"

/** The ones of the product. A test can cut an `open` here, when its record is written and its writer knows nothing. */
export const layerWorkspaces = Layer.effect(Workspaces, Effect.gen(function*() {
  const its = yield* Workspaces
  const context = yield* Effect.context<Files | Place | Store>()
  return { ...its, make: (change, from) => Effect.andThen(Effect.orDie(Effect.provide(cutHere("before the message"), context)), its.make(change, from)) }
})).pipe(Layer.provide(layerReal))
