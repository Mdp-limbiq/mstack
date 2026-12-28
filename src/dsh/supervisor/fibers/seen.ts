import { Effect, Schedule } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { Processes } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"

export default fiber({
  name: "seen",
  holds: "the sign of life that `supervise` looks for",
  while_paused: true,
  every: Schedule.spaced("10 seconds"),
  run: Effect.gen(function*() {
    const store = yield* Store
    const me = yield* (yield* Processes).identify(process.pid)
    yield* store.transaction((tx) =>
      tx.put("service", { name: "dsh", port: null, pid: process.pid, pid_started_at: me?.startedAt ?? null, seen_at: tx.at })
    )
  })
})
