import { Effect, Layer, Stream } from "effect"
import { progressNow } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { progress } from "../core/program/contracts/progress.ts"
import { layerAsk } from "../notifier/ask.ts"
import { linesIn, orFail } from "../notifier/several.ts"
import { layerSystem } from "../platform/layer.ts"
import { ownerSideHere } from "./owner-side/layer.ts"
import { projectsOf } from "./owner-side/projects.ts"

export default program(progress, {
  only: {
    run: ({ all }, { caller }) =>
      Stream.unwrap(Effect.gen(function*() {
        const [first, ...others] = yield* projectsOf(all === true)
        if (others.length === 0 && first!.host === null) return Stream.make({ project: first!.name, ...yield* progressNow() })
        const { lines } = yield* Effect.flatMap(linesIn([first!, ...others], { caller }), (found) => orFail(found, found.lines.length === 0))
        return Stream.fromIterable(lines)
      })),
    print: ({ line }) => line
  }
}, Layer.mergeAll(ownerSideHere, layerAsk, layerSystem))
