import { Effect, Layer } from "effect"
import { makeWorld } from "../../../../test/support/world.ts"
import type { World, WorldOptions } from "../../../../test/support/world.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { Place } from "../../program/place.ts"
import { layerRecords } from "../service.ts"

/** The place of a program that is run in the project of a world. */
export const placeOf = (world: Pick<World, "project" | "mstackHome" | "env">) =>
  Layer.succeed(Place, {
    project: Effect.succeed({ name: "facturas", path: world.project, host: null, controller: undefined }),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder: world.project,
    mstackHome: world.mstackHome,
    env: world.env
  })

export const recordsOf = (world: Parameters<typeof placeOf>[0]) => layerRecords.pipe(Layer.provide(placeOf(world)))

/** A world with real git, and its records in the real branch. */
export const withRecords = (options: WorldOptions = {}) =>
  Effect.map(makeWorld(options), (world) => ({ world, records: recordsOf(world) }))

export { layerSystem }
