// Starts a child that writes in a log and goes on for ever, says who it is, and waits to be killed.
//   node starts-a-child.ts <log> <marker>
import { Effect } from "effect"
import { Processes } from "../../../src/core/services/platform.ts"
import { layer } from "../../../src/platform/process.ts"

const [log, marker] = process.argv.slice(2)

const program = Effect.gen(function*() {
  const processes = yield* Processes
  // The shell ignores the polite signal, and has a child of its own.
  const child = yield* processes.start("sh", ["-c", "trap '' TERM; sleep 600 & echo started; while :; do wait; done"], {
    logTo: log!,
    env: { MSTACK_SESSION: marker! }
  })
  console.log(JSON.stringify({ pid: child.pid, startedAt: child.startedAt }))
  yield* Effect.never
})

Effect.runFork(program.pipe(Effect.scoped, Effect.provide(layer)))
// A fiber that waits for ever does not keep Node alive.
setInterval(() => {}, 1 << 30)
