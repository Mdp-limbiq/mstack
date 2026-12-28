import { Effect } from "effect"
import { submit } from "../core/program/contracts/submit.ts"
import { program } from "../core/program/contract.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { handOver } from "../core/stages/work/hand-over.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { waitChecks } from "../core/stages/work/wait-checks.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(submit, {
  only: {
    run: Effect.fnUntraced(function*(report, call) {
      const caller = yield* roleOfCall(call)
      return yield* waitChecks(yield* handOver(report, caller, call), caller.session)
    }),
    print: ({ change, commit, lines, log, number, tail }) =>
      [
        `${change}, submission ${number}: ${commit}`,
        ...lines,
        ...(tail === undefined ? [] : [tail.trimEnd()]),
        ...(log === undefined ? [] : [`The whole log: ${log}`])
      ].join("\n")
  }
}, layerOf(layerSystem))
