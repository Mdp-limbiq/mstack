import { Effect, Layer } from "effect"
import { Place } from "../../src/core/program/place.ts"
import { layerMachineStore, layerStore } from "../../src/core/state/index.ts"
import { layerProductWith } from "../../src/dsh/supervisor/product.ts"
import type { World } from "../support/world.ts"
import { layerRecords } from "./records.ts"
import { layerWorkspaces } from "./workspaces.ts"

/**
 * The product. The records and the workspaces are its own ones, with a place where a test can cut what goes on.
 */
export const layerParts = layerProductWith({
  Records: layerRecords,
  Workspaces: layerWorkspaces
} as Parameters<typeof layerProductWith>[0])

/** One project in one computer, for whoever is outside of dsh. */
const placeOf = (project: string, mstackHome: string) => {
  const one = { name: "facturas", path: project, host: null, controller: undefined }
  return Layer.succeed(Place, {
    project: Effect.succeed(one),
    projects: Effect.succeed([one]),
    controller: Effect.succeed(undefined),
    folder: project,
    mstackHome,
    env: {}
  })
}

/** The stores of a world, that the test and dsh have open at once. */
export const layerStoresOf = ({ mstackHome, project }: Pick<World, "mstackHome" | "project">) =>
  Layer.merge(layerStore, layerMachineStore).pipe(Layer.provideMerge(placeOf(project, mstackHome)))

/** Only the one of the project, for whoever knows nothing more than its folder. */
export const layerStoreAt = (project: string) => layerStore.pipe(Layer.provide(placeOf(project, project)))
