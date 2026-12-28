import { Layer, Stream } from "effect"
import { program } from "../core/program/contract.ts"
import { retire as contract } from "../core/program/contracts/retire.ts"
import { layerQueue } from "../core/tree/layer.ts"
import { layerSandboxOfShell } from "../dsh/roles/sandbox.ts"
import { layerPlatform } from "../platform/layer.ts"
import { retire } from "./retire/retire.ts"

export default program(contract, {
  only: {
    run: () => Stream.fromIterableEffect(retire),
    print: ({ what, where }) => `${what}: ${where}`
  }
}, layerQueue.pipe(Layer.provideMerge(Layer.merge(layerSandboxOfShell, layerPlatform))))
