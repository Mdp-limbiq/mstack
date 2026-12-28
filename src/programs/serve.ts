import { Effect } from "effect"
import { serve } from "../core/program/contracts/serve.ts"
import { program } from "../core/program/contract.ts"
import { serveChange } from "../core/serve/ask.ts"
import { layerOf } from "../core/stages/work/layer.ts"
import { layerSystem } from "../platform/layer.ts"
import { layerPorts } from "./serve/ports.ts"

export default program(serve, {
  only: {
    // The host does not give the ports: this is the only program that looks at them
    run: (given, { caller }) => serveChange(given, caller).pipe(Effect.provide(layerPorts)),
    print: ({ change, commit, log, side, unsaved, url, warning }) =>
      [
        url === null ? `The product of ${change} (${side}) is not running` : `The product of ${change} (${side}) answers at ${url}`,
        `Its commit: ${commit}${unsaved ? ", with something that has no commit" : ""}`,
        ...(warning === undefined ? [] : [warning]),
        `Its log: ${log}`
      ].join("\n")
  }
}, layerOf(layerSystem))
