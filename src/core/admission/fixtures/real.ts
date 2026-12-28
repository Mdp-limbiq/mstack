import { Effect, Layer } from "effect"
import { basename } from "node:path"
import { Place } from "../../program/place.ts"

/** The place of a program of the project of that folder, that has the name of its folder. */
export const placeIn = (folder: string, mstackHome: string) =>
  Layer.succeed(Place, {
    project: Effect.succeed({ name: basename(folder), path: folder, host: null, controller: undefined }),
    projects: Effect.succeed([]),
    controller: Effect.succeed(undefined),
    folder,
    mstackHome,
    env: {}
  })
