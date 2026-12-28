import { Effect, Layer } from "effect"
import { answerDecision, progressLine } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { answer } from "../core/program/contracts/answer.ts"
import { layerSystem } from "../platform/layer.ts"
import { ownerSide } from "./owner-side/layer.ts"

export default program(answer, {
  only: {
    run: (given, call) =>
      answerDecision(given, call, Effect.map(progressLine(), (progress) => ({
        decision: given.decision,
        option: given.option,
        state: "answered",
        progress
      }))),
    print: ({ decision, option, state }) => `${decision}: ${state}, ${option}\n`
  }
}, Layer.merge(ownerSide, layerSystem))
