import { Effect, Layer } from "effect"
import { Unavailable } from "../core/schema/errors.ts"
import { Platform } from "../core/services/platform.ts"
import { layer as files } from "./files.ts"
import { layer as git } from "./git.ts"
import { layerPlatformLinux } from "./linux/platform.ts"
import { layerPlatformMacos } from "./macos/platform.ts"
import { layer as processes } from "./process.ts"
import { layerLocks } from "./sqlite.ts"

/** What is the same on every system: `Processes`, `Git`, `Files` and `Locks`. `Platform` is of each one. */
export const layerSystem = Layer.mergeAll(processes, git, files, layerLocks)

/** `Platform` of the system where it runs. */
export const layerPlatform: Layer.Layer<Platform, Unavailable> = process.platform === "darwin"
  ? layerPlatformMacos
  : process.platform === "linux"
  ? layerPlatformLinux
  : Layer.effect(Platform, Effect.fail(new Unavailable({ needs: "macOS or Linux", says: `mstack does not run on ${process.platform}` })))
