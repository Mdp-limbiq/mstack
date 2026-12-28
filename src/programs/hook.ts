import { hook } from "../core/program/contracts/hook.ts"
import { program } from "../core/program/contract.ts"
import { layerAsk } from "../notifier/ask.ts"
import { answerHook } from "../notifier/hook.ts"
import { hookLayer } from "../notifier/layers.ts"

export default program(hook, {
  only: { run: ({ event, given, tool }) => answerHook(event, tool, given) }
}, hookLayer(layerAsk))
