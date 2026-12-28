import { Cause, Effect, Queue, Stream } from "effect"
import { join } from "node:path"
import { Place } from "../../../src/core/program/place.ts"
import { fiber } from "../../../src/core/services/fiber.ts"
import { Sessions } from "../../../src/core/services/host.ts"
import type { SessionEvent } from "../../../src/core/services/host.ts"
import { Files } from "../../../src/core/services/platform.ts"
import type { Uuid } from "../../../src/core/schema/ids.ts"
import { Store } from "../../../src/core/services/store.ts"
import type { Host } from "../../../src/dsh/supervisor/host.ts"

// For a test that runs inside dsh, in the place of the fibers of the supervisor. What it saw is in a file, and the test
// waits for the event that says that it is there.

export const seenFile = "seen.json"

/** `work` gives what it saw. One that fails is written too, so the test ends and does not wait. */
export const tryInside = <E>(work: Effect.Effect<unknown, E, Host | import("effect").Scope.Scope>) =>
  fiber<Host>({
    name: "only",
    holds: "the test",
    run: Effect.gen(function*() {
      const { folder } = yield* Place
      const seen = yield* Effect.scoped(work).pipe(Effect.catchCause((cause) => Effect.succeed({ failed: Cause.pretty(cause) })))
      yield* (yield* Files).write(join(folder, ".mstack", "state", seenFile), JSON.stringify(seen))
      yield* (yield* Store).transaction((tx) => tx.event({ actor: "try-host", kind: "session.tried", subject: "try-host", data: {} }))
      // A program of node with nothing to wait for ends, and the supervisor always has something
      return yield* Effect.forever(Effect.sleep("1 minute"))
    }).pipe(Effect.orDie)
  })

type Use = Extract<SessionEvent, { _tag: "TurnEnded" | "Used" }>

/** What a session does, one event after the other. */
export const listen = Effect.gen(function*() {
  const sessions = yield* Sessions
  const all = new Map<string, Queue.Queue<SessionEvent>>()
  const uses: Array<Use> = []
  const of = (session: string) => {
    const known = all.get(session) ?? Effect.runSync(Queue.unbounded<SessionEvent>())
    all.set(session, known)
    return known
  }
  yield* Effect.forkScoped(Stream.runForEach(sessions.events, (event) => Queue.offer(of(event.session), event)))
  // From its first event on, and the fiber starts when this one waits
  yield* Effect.yieldNow
  return {
    /** Its events until one like this, with it. */
    until: Effect.fnUntraced(function*<K extends SessionEvent["_tag"]>(session: Uuid, tag: K) {
      const before: Array<SessionEvent["_tag"]> = []
      while (true) {
        const event = yield* Queue.take(of(session))
        if (event._tag === "TurnEnded" || event._tag === "Used") uses.push(event)
        if (event._tag === tag) return { event: event as Extract<SessionEvent, { _tag: K }>, before }
        if (event._tag !== "Used" && event._tag !== "Timed") before.push(event._tag)
      }
    }),
    /** Of what came until now, what says that something was used. */
    uses
  }
})
