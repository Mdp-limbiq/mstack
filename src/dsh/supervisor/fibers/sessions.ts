import { Clock, Effect, Stream } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { Store } from "../../../core/services/store.ts"
import { AtWork } from "../at-work.ts"
import { closeEnded, closeIdle } from "../close-ended.ts"
import { giveAll } from "../give.ts"
import { orEvery } from "../ticks.ts"
import { settings } from "../../../core/settings.ts"

/** Until the first one that rests is due, or the time in which all is computed again though nothing changed. */
const nextPass = Effect.gen(function*() {
  const longest = (yield* settings).duties.poll_seconds * 1000
  const { rests, remindAt } = yield* AtWork
  const now = yield* Clock.currentTimeMillis
  return Math.min(longest, ...[...remindAt.values(), ...[...rests.values()].map(({ until }) => until)].flatMap((until) => until > now ? [until - now] : []))
})

export default fiber({
  name: "sessions",
  holds: "giving each role what it owes",
  run: Effect.gen(function*() {
    const store = yield* Store
    const pass = Effect.andThen(closeEnded, Effect.flatMap(giveAll, closeIdle))
    // A pass that is cut leaves a session that is half open
    yield* Stream.runForEach(orEvery(store.changes, nextPass), () => Effect.uninterruptible(pass))
  })
})
