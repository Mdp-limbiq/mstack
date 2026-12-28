import { Effect, Stream } from "effect"
import { tellAnswered } from "../../../core/questions/answer.ts"
import { Store } from "../../../core/services/store.ts"
import { fiber } from "../../../core/services/fiber.ts"
import type { Host } from "../host.ts"
import { orEvery } from "../ticks.ts"

/** `research answer` says it itself. This is for the one that died between its answer and its message. */
export default fiber<Host>({
  name: "answers",
  holds: "telling who asked that their questions have an answer",
  run: Effect.gen(function*() {
    const store = yield* Store
    yield* Stream.runForEach(orEvery(store.changes, Effect.succeed(30_000)), () => tellAnswered)
  })
})
