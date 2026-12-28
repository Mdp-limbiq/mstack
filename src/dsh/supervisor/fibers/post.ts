import { Effect, Stream } from "effect"
import { Bus } from "../../../core/services/bus.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Store } from "../../../core/services/store.ts"
import { Dsh } from "../../roles/dsh.ts"
import { orEvery } from "../ticks.ts"

/** Whatever cannot travel stays in `outbox`, and the next time tries it again. */
const deliver = Effect.gen(function*() {
  const { logger } = yield* Dsh
  yield* (yield* Bus).deliver.pipe(
    // It has a flag already, and the ones after it were posted
    Effect.catchTag("OtherText", (error) => Effect.sync(() => logger.error(error.message))),
    Effect.catchTag("Unavailable", () => Effect.void)
  )
})

export default fiber({
  name: "post",
  holds: "what one role says to another",
  while_paused: true,
  run: Effect.gen(function*() {
    const store = yield* Store
    yield* Stream.runForEach(orEvery(store.changes, Effect.succeed(5_000)), () => deliver)
  })
})
