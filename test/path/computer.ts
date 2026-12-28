import { Effect, Layer } from "effect"
import { layerAccounts } from "../../src/core/accounts/index.ts"
import { Place } from "../../src/core/program/place.ts"
import { layerMachineStore } from "../../src/core/state/index.ts"
import { layerCredentials } from "../../src/dsh/accounts/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"

/** The accounts and the sign-ins of a computer, by the folder where it keeps them. Outside of dsh, and of any project. */
export const layerComputer = (mstackHome: string) =>
  layerAccounts.pipe(
    Layer.provideMerge(layerCredentials),
    Layer.provideMerge(layerMachineStore),
    Layer.provideMerge(Layer.succeed(Place, {
      project: Effect.die("no project"),
      projects: Effect.succeed([]),
      controller: Effect.succeed(undefined),
      folder: mstackHome,
      mstackHome,
      env: {}
    })),
    Layer.provideMerge(layerSystem)
  )
