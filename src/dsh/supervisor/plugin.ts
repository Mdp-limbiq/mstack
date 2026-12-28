import type { Context as Cordis } from "@deepseek-ai/cordis"
import { Effect, Layer, ManagedRuntime } from "effect"
import { join } from "node:path"
import { Place } from "../../core/program/place.ts"
import { layerSystem } from "../../platform/layer.ts"
import type { PluginConfig } from "../profile/write.ts"
import { ask, Dsh, inject } from "../roles/dsh.ts"
import { Programs } from "../roles/programs.ts"
import { layerSandbox } from "../roles/sandbox.ts"
import { layerSessions } from "../roles/sessions.ts"
import { layerAtWork } from "./at-work.ts"
import { layerFinish } from "./finish.ts"
import type { Finishers } from "./finish.ts"
import { layerGoals } from "./goals.ts"
import type { Ground, Parts } from "./host.ts"
import { layerJobs } from "./jobs.ts"
import { layerSchedules } from "./schedules.ts"
import { runFibers } from "./run-fibers.ts"

export const layerPlace = ({ folder, mstackHome, project }: PluginConfig) => {
  const one = { name: project, path: folder, host: null, controller: undefined }
  return Layer.succeed(Place, {
    project: Effect.succeed(one),
    projects: Effect.succeed([one]),
    controller: Effect.succeed(undefined),
    folder,
    mstackHome,
    env: process.env
  })
}

export interface PluginParts<E> {
  /** The services of the other pieces. */
  readonly layer: Layer.Layer<Parts, E, Ground>
  /** How a program that was cut halfway is finished, when it is not the one of `src/core`. */
  readonly finish?: Finishers<Ground | Parts>
  readonly load: Programs["Service"]["load"]
}

/** What dsh warns about is written nowhere without an exporter. `supervise` keeps the outputs of dsh in a file. */
const keepWarnings = (dsh: Cordis) =>
  dsh.logger.exporter({
    levels: { default: 2 },
    export: ({ args, name, type }) => {
      if (type === "warn" || type === "error") console.error(`${new Date().toISOString()} ${type} ${name}: ${args.map(String).join(" ")}`)
    }
  })

/** The plugin that dsh loads: one runtime of Effect, that ends with it. */
export const mstackPlugin = <E>({ finish, layer, load }: PluginParts<E>) => ({
  name: "mstack",
  inject,
  apply: async (dsh: Cordis, config: PluginConfig) => {
    keepWarnings(dsh)
    const ground = layerSandbox.pipe(
      Layer.provideMerge(Layer.mergeAll(Layer.succeed(Dsh, dsh), layerPlace(config), layerSystem))
    )
    const host = layerSchedules.pipe(
      Layer.provideMerge(layerGoals),
      Layer.provideMerge(Layer.mergeAll(layerSessions, layerJobs, layerAtWork, layerFinish(finish))),
      Layer.provideMerge(Layer.succeed(Programs, { load })),
      Layer.provideMerge(layer),
      Layer.provideMerge(ground)
    )
    // Inside `apply` dsh has not ended loading, and waiting for that here would wait for ever
    const fibers = Layer.effectDiscard(Effect.forkScoped(runFibers.pipe(Effect.tapCause((cause) => Effect.logError(cause)))))
    const runtime = ManagedRuntime.make(fibers.pipe(Layer.provideMerge(host)))
    dsh.effect(() => () => runtime.dispose())
    // Without it a store that does not open would be noticed only by the first tool
    await runtime.context()
  }
})
