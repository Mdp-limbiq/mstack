import { notifier } from "../core/program/contracts/notifier.ts"
import { program } from "../core/program/contract.ts"
import { layerAsk } from "../notifier/ask.ts"
import { notifierLayer } from "../notifier/layers.ts"
import { runNotifier } from "../notifier/run.ts"

export default program(notifier, {
  only: { run: () => runNotifier }
}, notifierLayer(layerAsk))
