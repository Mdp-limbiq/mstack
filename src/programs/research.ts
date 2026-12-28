import { Effect, Stream } from "effect"
import { program } from "../core/program/contract.ts"
import { research } from "../core/program/contracts/research.ts"
import { answerResearch } from "../core/questions/answer.ts"
import { askResearch } from "../core/questions/ask.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(research, {
  ask: {
    run: (given, call) =>
      Stream.fromIterableEffect(Effect.flatMap(roleOfCall(call), (by) => askResearch(given, by, call))),
    print: ({ id, question }) => `${id}: asked. ${question}`
  },
  answer: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* answerResearch(given, yield* roleOfCall(call), call)
    }),
    print: ({ id, to }) => `${id} has its answer, and ${to} gets it.`
  }
}, layerOf(layerSystem))
