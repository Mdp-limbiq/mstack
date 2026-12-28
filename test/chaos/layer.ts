import { Effect, Layer } from "effect"
import { layerDuties } from "../../src/core/duties/index.ts"
import { layerGuidance } from "../../src/core/guidance/index.ts"
import { Place } from "../../src/core/program/place.ts"
import { openSandbox } from "../../src/core/tree/fixtures/host.ts"
import { layerQueueOf } from "../../src/core/tree/fixtures/shop.ts"

/** All the pieces that the programs of a change use, over a `Place` and the system. Only the places of the computer and the sandbox are stand-ins. */
export const layerOfTeam = layerGuidance.pipe(Layer.provideMerge(layerDuties), Layer.provideMerge(layerQueueOf), Layer.provideMerge(openSandbox))

export const placeOf = ({ mstackHome, project }: { readonly project: string; readonly mstackHome: string }) => {
  const one = { name: "facturas", path: project, host: null, controller: undefined }
  return Layer.succeed(Place, {
    project: Effect.succeed(one),
    projects: Effect.succeed([one]),
    controller: Effect.succeed(undefined),
    folder: project,
    mstackHome,
    env: process.env
  })
}
