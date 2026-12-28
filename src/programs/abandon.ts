import { Effect } from "effect"
import { abandon } from "../core/program/contracts/abandon.ts"
import { program } from "../core/program/contract.ts"
import { abandonChange } from "../core/stages/work/abandon.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(abandon, {
  only: {
    run: Effect.fnUntraced(function*({ change, reason }, call) {
      return yield* abandonChange(change, reason, (yield* roleOfCall(call)).address, call)
    }),
    print: ({ change, saved }) => `${change} is abandoned. Its work: ${saved}`
  }
}, layerOf(layerSystem))
