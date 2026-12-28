// Holds a lock until it is killed.
//   node holds-a-lock.ts <lock>
import { Effect } from "effect"
import { Locks } from "../../../src/core/services/platform.ts"
import { layerLocks } from "../../../src/platform/sqlite.ts"

const program = Effect.gen(function*() {
  const locks = yield* Locks
  yield* locks.tryHold(process.argv[2]!)
  console.log("held")
  yield* Effect.never
})

Effect.runFork(program.pipe(Effect.scoped, Effect.provide(layerLocks)))
setInterval(() => {}, 1 << 30)
