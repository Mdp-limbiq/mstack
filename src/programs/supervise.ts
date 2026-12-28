import { Effect, Layer } from "effect"
import { sendLayer } from "../bus/send-layer.ts"
import { supervise as contract } from "../core/program/contracts/supervise.ts"
import { program } from "../core/program/contract.ts"
import { Place } from "../core/program/place.ts"
import { layerOfAccounts } from "../dsh/accounts/layer.ts"
import { layerDshProgram } from "../dsh/supervisor/outside/dsh-program.ts"
import { supervise } from "../dsh/supervisor/outside/supervise.ts"
import { layerPlatform } from "../platform/layer.ts"
import { undoLeftStop } from "./setup/services.ts"

export default program(contract, {
  only: {
    run: Effect.fnUntraced(function*(given, { caller }) {
      if (caller._tag === "Service") {
        const { path } = yield* (yield* Place).project
        yield* undoLeftStop(path).pipe(
          Effect.catch((error) => Effect.logWarning(`what a setup that was cut left asked was not undone: ${error.message}`))
        )
      }
      return yield* supervise(given, caller)
    }),
    print: ({ state }) => state
  }
}, layerDshProgram.pipe(Layer.provide(layerOfAccounts), Layer.provideMerge(Layer.merge(sendLayer(), layerPlatform))))
