import { Effect } from "effect"
import { settleFlag } from "../core/flags/settle.ts"
import { program } from "../core/program/contract.ts"
import { flag } from "../core/program/contracts/flag.ts"
import { roleOfCall } from "../core/stages/work/caller.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"

export default program(flag, {
  settle: {
    run: Effect.fnUntraced(function*(given, call) {
      return yield* settleFlag(given, yield* roleOfCall(call), call)
    }),
    print: ({ id }) => `The flag ${id} is settled, and what you found is in the decision log.`
  }
}, layerOf(layerSystem))
