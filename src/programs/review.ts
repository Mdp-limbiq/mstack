import { Effect, Layer } from "effect"
import { report } from "../core/architectures/read.ts"
import { reviews as review } from "../core/program/contracts/review.ts"
import { program } from "../core/program/contract.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerGuidance, layerOf } from "../core/stages/work/layer.ts"
import { giveVerdict } from "../core/stages/work/verdict.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(review, {
  only: {
    run: Effect.fnUntraced(function*(given, call) {
      const { architecture } = given
      const caller = yield* roleOfCall(call)
      return yield* architecture === undefined ? giveVerdict({ ...given, verdict: given.verdict! }, caller, call) : report(architecture, given.text!, caller, call)
    }),
    print: ({ next, round, subject, verdict }) => verdict === undefined ? `Reading of ${subject} reported.` : `${subject}, round ${round}: ${verdict}. The next step is of ${next}`
  }
}, layerGuidance.pipe(Layer.provideMerge(layerOf(layerSystem))))
