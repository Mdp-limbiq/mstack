import { Effect, Layer } from "effect"
import { join } from "node:path"
import { layer as layerFiles } from "../../../platform/files.ts"
import { Place } from "../../program/place.ts"
import { Files } from "../../services/platform.ts"
import { layerMachineStore, layerStore } from "../index.ts"

// A computer with a project, for the tests of the stores and for the programs that they start.

/** The project is the folder `project` of `root`, and the home is `home`. */
export const placeIn = (root: string, host: string | null = null) =>
  Layer.succeed(Place, {
    project: Effect.succeed({ name: "facturas", path: join(root, "project"), host, controller: undefined }),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder: join(root, "project"),
    mstackHome: join(root, "home", ".mstack"),
    env: {}
  })

/** Inside another one it is the same connection, whatever its root says: a layer is built once. */
export const storeIn = (root: string) => layerStore.pipe(Layer.provideMerge(placeIn(root)), Layer.provideMerge(layerFiles))
export const machineIn = (root: string) => layerMachineStore.pipe(Layer.provideMerge(placeIn(root)), Layer.provideMerge(layerFiles))

/** With a connection of its own, as another program has. */
export const asAnother = (root: string) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.provide(effect, storeIn(root), { local: true })

/** A project that nobody has opened. Its path has a space. */
export const newRoot = Effect.gen(function*() {
  const files = yield* Files
  const root = yield* files.temporaryFolder("mstack store ")
  yield* files.write(join(root, "project", "mstack.yaml"), "format: \"2.0\"\n")
  return root
})
