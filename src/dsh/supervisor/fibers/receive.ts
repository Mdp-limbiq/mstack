import { Effect } from "effect"
import { Bus } from "../../../core/services/bus.ts"
import { fiber } from "../../../core/services/fiber.ts"

export default fiber({
  name: "receive",
  holds: "what arrives from the bus",
  while_paused: true,
  run: Effect.gen(function*() {
    const bus = yield* Bus
    // While the server is down it waits for it. Whether that lasts too long is of the fiber of the server
    yield* Effect.forever(bus.receive.pipe(Effect.catchTag("Unavailable", () => Effect.sleep("500 millis"))))
  })
})
