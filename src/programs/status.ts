import { Layer, Stream } from "effect"
import { statusLines } from "../core/owner/index.ts"
import { program } from "../core/program/contract.ts"
import { status } from "../core/program/contracts/status.ts"
import { layerSystem } from "../platform/layer.ts"
import { withStages } from "./owner-side/layer.ts"

export default program(status, {
  only: {
    run: ({ name }) => Stream.fromIterableEffect(statusLines(name)),
    printAll: (lines) => lines.length === 0 ? "Nothing moves and nothing waits." : lines.map(({ text }) => text).join("\n")
  }
}, Layer.merge(withStages, layerSystem))
