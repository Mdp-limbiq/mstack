import { Layer } from "effect"
import { cleanup as contract } from "../core/program/contracts/cleanup.ts"
import { program } from "../core/program/contract.ts"
import { layerQueue } from "../core/tree/layer.ts"
import { layerSandboxOfShell } from "../dsh/roles/sandbox.ts"
import { cleanup } from "./cleanup/cleanup.ts"

export default program(contract, {
  only: {
    run: ({ dry_run }) => cleanup(dry_run === true),
    print: ({ path, removed, what, why_left }) =>
      why_left !== undefined ? `stays    ${what}  ${path}: ${why_left}` : `${removed ? "removed" : "would go"}  ${what}  ${path}`,
    code: ({ why_left }) => why_left === undefined ? 0 : 1
  }
}, layerQueue.pipe(Layer.provideMerge(layerSandboxOfShell)))
