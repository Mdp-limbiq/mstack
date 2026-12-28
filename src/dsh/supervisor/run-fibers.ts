import { Cause, Clock, Data, Duration, Effect, Schedule, Stream, SubscriptionRef } from "effect"
import { raiseFlag } from "../../core/duties/state/raise-flag.ts"
import type { FiberFile } from "../../core/services/fiber.ts"
import { Store } from "../../core/services/store.ts"
import { modulesIn } from "../../modules.ts"
import { ask, Dsh } from "../roles/dsh.ts"
import { defaults, settings } from "../../core/settings.ts"
import { AtWork } from "./at-work.ts"
import type { Host } from "./host.ts"
import { tellOwner } from "../../core/duties/state/tell-owner.ts"
import { textsForOwner } from "./owner.ts"
import { recover } from "./recover.ts"
import { withDefaults } from "./settings.ts"
import { countEnds, downtime } from "./restarts.ts"
import { modeWanted, noteMode, tellMode } from "./wanted.ts"

class CameToItsEnd extends Data.TaggedError("CameToItsEnd")<{ readonly message: string }> {}

const flagDown = Effect.fnUntraced(function*({ holds, name }: FiberFile<Host>, why: string, since: number, duties: typeof defaults.duties) {
  const { restart_failures, restart_window_minutes, restart_pause_minutes } = duties
  yield* raiseFlag(yield* Store, {
    facts: ["fiber", name, new Date(since).toISOString()],
    subject: "supervisor",
    text: `\`${name}\` of the supervisor ended ${restart_failures} times in ${restart_window_minutes} minutes. It is left down for ${restart_pause_minutes} minutes, and this stops meanwhile: ${holds}. The last time:\n\n${why}`
  })
  if (name === "bus") yield* tellOwner({
    kind: "stopped", name, since,
    ...(yield* textsForOwner).serviceDown({ service: "bus", failures: restart_failures, window: restart_window_minutes, pause: restart_pause_minutes })
  })
})

const provisional = (current: typeof defaults) => current === defaults || "ignored" in current

/** The scheduled passes are spaced from the last finish. A correction can bring the next one forward. */
const waitForPass = Effect.fnUntraced(function*(every: (hours: typeof defaults.hours) => Schedule.Schedule<unknown>) {
  const start = yield* Clock.currentTimeMillis
  while (true) {
    const next = yield* settings
    const step = yield* Schedule.toStep(every(next.hours))
    const [, delay] = yield* step(start, undefined)
    const left = start + Duration.toMillis(delay) - (yield* Clock.currentTimeMillis)
    if (left <= 0) return
    if (!provisional(next)) return yield* Effect.sleep(left)
    yield* Effect.sleep(Math.min(left, next.duties.poll_seconds * 1000))
  }
})

/**
 * Runs one for ever. In Effect 4 a fiber that fails says nothing, so each end is written, and it starts again after a short wait. Repeated failures pause it.
 */
export const keep = Effect.fnUntraced(function*(one: FiberFile<Host>) {
  const { every, holds, name, run } = one
  const { logger } = yield* Dsh
  const stoppedSince = countEnds()
  const work = Effect.gen(function*() {
    const current = yield* settings
    if (every === undefined) {
      yield* run
      return yield* new CameToItsEnd({ message: "it came to its end" })
    }
    if (typeof every !== "function") return yield* Effect.repeat(run, every)
    if (!provisional(current)) return yield* Effect.repeat(run, every(current.hours))
    yield* run
    yield* waitForPass(every)
  })
  const ended = Effect.fnUntraced(function*(cause: Cause.Cause<unknown>) {
    if (Cause.hasInterruptsOnly(cause)) return yield* Effect.interrupt
    const why = Cause.pretty(cause)
    logger.error(`the fiber ${name} ended, and ${holds} stops until it is back: ${why}`)
    const { duties } = yield* settings
    const since = stoppedSince(yield* Clock.currentTimeMillis, duties)
    if (since === undefined) return yield* Effect.sleep(duties.restart_seconds * 1000)
    yield* flagDown(one, why, since, duties).pipe(Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.interrupt :
      Effect.sync(() => logger.error(`nobody was told that ${name} is down: ${Cause.pretty(cause)}`))))
    yield* Effect.sleep(downtime(duties))
  })
  yield* work.pipe(Effect.catchCause(ended), Effect.forever)
}, withDefaults)

/** Only while nobody asked for a pause. A pass that began ends: an opening that is cut leaves half a session. */
const whileRunning = Effect.fnUntraced(function*<A, E, R>(work: Effect.Effect<A, E, R>) {
  const { mode } = yield* AtWork
  const waitFor = (runs: boolean) => Stream.runHead(Stream.filter(SubscriptionRef.changes(mode), (now) => (now === "run") === runs))
  yield* Effect.forever(Effect.andThen(waitFor(true), Effect.raceFirst(work, waitFor(false))))
})

/** All the files of `fibers/`, when dsh ended loading: before that there are presets that are not there yet. */
export const runFibers = Effect.gen(function*() {
  const { loader } = yield* Dsh
  const { mode } = yield* AtWork
  const found = yield* Effect.promise(() => modulesIn("dsh/supervisor/fibers"))
  yield* ask("its start", () => loader.await())
  const wanted = yield* modeWanted
  yield* SubscriptionRef.set(mode, wanted)
  yield* noteMode(wanted)
  yield* tellMode(wanted)
  yield* recover
  yield* Effect.forEach(Object.values(found), (module) => {
    const one = module.default as FiberFile<Host>
    return one.while_paused === true ? keep(one) : whileRunning(keep(one))
  }, { concurrency: "unbounded", discard: true })
})
