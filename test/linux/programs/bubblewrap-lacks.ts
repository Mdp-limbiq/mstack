import { NodeRuntime } from "@effect/platform-node"
import { Console, Effect } from "effect"
import { bubblewrapLacks } from "../../../src/platform/linux/bubblewrap.ts"
import { systemReads } from "../../../src/platform/linux/reads.ts"
import { layer } from "../../../src/platform/process.ts"

// For test/linux/run.sh: what the sandbox lacks here and its command, in two lines, or nothing.

NodeRuntime.runMain(Effect.gen(function*() {
  const lack = yield* bubblewrapLacks(systemReads)
  if (lack !== undefined) yield* Console.log(`${lack.says}\n${lack.fix}`)
}).pipe(Effect.provide(layer)))
