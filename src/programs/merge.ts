import { Stream } from "effect"
import { merge } from "../core/program/contracts/merge.ts"
import { program } from "../core/program/contract.ts"
import { Refused } from "../core/schema/errors.ts"
import { pass } from "../core/tree/index.ts"
import { layerQueue } from "../core/tree/layer.ts"

export default program(merge, {
  only: {
    run: (_, call) => call.caller._tag === "Supervisor" ? pass : Stream.fail(new Refused({
      rule: "not-the-supervisor",
      says: "only the supervisor runs the queue",
      satisfy: "Changes enter automatically after review and checks"
    })),
    print: ({ text }) => text,
    code: ({ result }) => result === "merged" ? 0 : 1
  }
}, layerQueue)
