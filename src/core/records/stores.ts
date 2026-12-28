import { Context, Effect, Layer, Option } from "effect"
import { importModule } from "../../modules.ts"
import type { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import type { Files } from "../services/platform.ts"
import { MachineStore, Store } from "../services/store.ts"

interface StateModule {
  readonly layerStore: Layer.Layer<Store, Unavailable, Place | Files>
  readonly layerMachineStore: Layer.Layer<MachineStore, Unavailable, Place | Files>
}

const load = Effect.gen(function*() {
  const module = importModule("core/state/index")
  if (module === undefined) return yield* new Unavailable({ needs: "the state store", says: "this build of mstack does not have it" })
  return (yield* Effect.promise(() => module)) as unknown as StateModule
})

/**
 * The stores for the only form of `record` that looks at them, so that who reads a record opens none. The host has them
 * open already, and then they are those.
 */
const opened = <I, S>(service: Context.Service<I, S>, layerOf: (module: StateModule) => Layer.Layer<I, Unavailable, Place | Files>) =>
  Effect.gen(function*() {
    const here = Option.getOrUndefined(yield* Effect.serviceOption(service))
    if (here !== undefined) return here
    return Context.get(yield* Layer.build(layerOf(yield* load)), service)
  })

export const theStore = opened(Store, (module) => module.layerStore)
export const theMachineStore = opened(MachineStore, (module) => module.layerMachineStore)
