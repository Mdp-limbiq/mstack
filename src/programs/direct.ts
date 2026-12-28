import { Effect, Layer } from "effect"
import { direct } from "../core/program/contracts/direct.ts"
import { program } from "../core/program/contract.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { directChange } from "../core/stages/work/directing.ts"
import { layerDuties, layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(direct, {
  only: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* directChange(given, (yield* roleOfCall(call)).address, call)
    }),
    print: ({ change, stage, to }) => `${change} goes to its ${to}. It is \`${stage}\``
  }
}, layerDuties.pipe(Layer.provideMerge(layerOf(layerSystem))))
