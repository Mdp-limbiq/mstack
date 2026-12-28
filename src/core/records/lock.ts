import { Effect, Schedule } from "effect"
import type { Duration } from "effect"
import { dirname } from "node:path"
import { Unavailable } from "../schema/errors.ts"
import { Files, Locks } from "../services/platform.ts"

/** Waits for a lock that others hold for a moment, and holds it until the scope closes. */
export const holdLock = Effect.fnUntraced(function*(
  path: string,
  { atMost = "1 minute", says = "another program has held it for a minute" }: { readonly atMost?: Duration.Input; readonly says?: string } = {}
) {
  const stuck = Effect.fail(new Unavailable({ needs: path, says }))
  yield* (yield* Files).makeFolder(dirname(path), 0o700)
  yield* (yield* Locks).tryHold(path).pipe(
    Effect.retry({ while: (error) => error._tag === "Locked", schedule: Schedule.spaced("10 millis") }),
    Effect.timeoutOrElse({ duration: atMost, orElse: () => stuck }),
    Effect.catchTag("Locked", () => stuck)
  )
})
