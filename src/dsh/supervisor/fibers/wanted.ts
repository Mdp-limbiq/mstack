import { Effect, Schedule, SubscriptionRef } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { AtWork } from "../at-work.ts"
import { beQuiet } from "../quiet.ts"
import { modeWanted, noteMode, tellMode } from "../wanted.ts"

export const followWanted = Effect.gen(function*() {
  const { mode } = yield* AtWork
  const wanted = yield* modeWanted
  if (wanted === (yield* SubscriptionRef.get(mode))) return
  if (wanted !== "run") return yield* beQuiet(wanted)
  yield* noteMode("run")
  yield* tellMode("run")
  yield* SubscriptionRef.set(mode, "run")
})

export default fiber({
  name: "wanted",
  holds: "`supervise --stop` and `--pause`",
  while_paused: true,
  every: Schedule.spaced("1 second"),
  run: followWanted
})
