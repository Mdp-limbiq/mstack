import { Effect, Layer } from "effect"
import { runAsProcess } from "../../../core/program/shell.ts"
import { Files } from "../../../core/services/platform.ts"
import { layerSystem } from "../../../platform/layer.ts"
import controller from "../../controller.ts"

// `controller` as a real process that dies with SIGKILL right after its write number `DIES_AFTER`.

let left = Number(process.env["DIES_AFTER"])

const mortal = Layer.effect(Files, Effect.map(Files, (files) =>
  Files.of({
    ...files,
    write: (...given) =>
      files.write(...given).pipe(Effect.tap(() =>
        Effect.sync(() => {
          left -= 1
          if (left === 0) process.kill(process.pid, "SIGKILL")
        })))
  }))).pipe(Layer.provideMerge(layerSystem))

runAsProcess({ ...controller, layer: mortal }, { args: process.argv.slice(2) })
