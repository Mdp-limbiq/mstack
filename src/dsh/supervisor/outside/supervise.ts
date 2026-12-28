import { Clock, Effect, Schedule } from "effect"
import type { Caller } from "../../../core/program/caller.ts"
import { Place } from "../../../core/program/place.ts"
import { Refused, Unavailable } from "../../../core/schema/errors.ts"
import { Processes } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import type { LeaseTaken } from "../../../core/services/store.ts"
import { isGone } from "../../../core/state/lease.ts"
import { modeNow, modeWanted, noteMode, tellMode, wantMode } from "../wanted.ts"
import { keepAlive } from "./keep-alive.ts"
import { rebuildLease, supervisorLease } from "./leases.ts"
import { endLeft } from "./left.ts"
import { holdPlace } from "./may-start.ts"

const lasts = "30 seconds"
/** More than `toBeQuiet`, and dsh has to end after it. */
const patience = "5 minutes"

const already = Effect.fnUntraced(function*({ holder }: LeaseTaken) {
  const pid = holder.split("/")[0]
  const isOfRebuild = (yield* (yield* Store).row("lease", { name: rebuildLease }))?.holder.split("/")[0] === pid
  return yield* new Refused({
    rule: "already-supervised",
    says: `${isOfRebuild ? "`mstack rebuild` is at work in" : "Another `mstack supervise` has"} this project: the process ${pid}`,
    satisfy: isOfRebuild ? "Call this again when it ends" : "Leave that one, or end it with `mstack supervise --stop`"
  })
})

const isFree = Effect.gen(function*() {
  const its = yield* (yield* Store).row("lease", { name: supervisorLease })
  return its === undefined || Date.parse(its.expires_at) <= (yield* Clock.currentTimeMillis) || isGone(its.holder)
})
/** `supervise` was killed, and its dsh goes on alone: it still reads what is asked, and it writes its row every ten seconds. */
const isDshAlone = Effect.gen(function*() {
  const its = yield* (yield* Store).row("service", { name: "dsh" })
  if (its?.pid == null || its.pid_started_at === null || its.seen_at === null) return false
  if ((yield* Clock.currentTimeMillis) - Date.parse(its.seen_at) > 60_000) return false
  return yield* (yield* Processes).isAlive({ pid: its.pid, startedAt: its.pid_started_at })
})
const untilTrue = <E, R>(look: Effect.Effect<boolean, E, R>) => Effect.repeat(look, { until: (now) => now, schedule: Schedule.spaced("500 millis") })
const orTooLate = (says: string) =>
  Effect.timeoutOrElse({ duration: patience, orElse: () => Effect.fail(new Unavailable({ needs: "the supervisor", says })) })

/** With nobody that supervises, nobody else ends dsh and its bus. In the lease, so that it is never the dsh of one that starts now. */
const endAlone = Effect.scoped(Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  yield* (yield* Store).lease(supervisorLease, lasts)
  if ((yield* modeWanted) !== "stop") return false
  yield* endLeft(path)
  return true
})).pipe(Effect.catchTag("LeaseTaken", () => Effect.succeed(false)))

/** `--stop` and `--pause`: asked in a file, that stays, so nobody starts to work when the computer starts again. */
export const quiet = Effect.fnUntraced(function*(mode: "pause" | "stop", want: ReturnType<typeof wantMode> = wantMode(mode)) {
  yield* want
  const isQuiet = Effect.gen(function*() {
    if ((yield* modeWanted) !== mode) return yield* new Unavailable({ needs: "the supervisor", says: "somebody asked it for something else meanwhile" })
    // Paused, dsh goes on. With nobody that supervises there is nobody that works
    if (mode === "pause" && (yield* modeNow) === mode) return true
    if (!(yield* isFree)) return false
    if ((yield* modeNow) !== mode && (yield* isDshAlone)) return false
    if (mode === "stop" && !(yield* endAlone)) return false
    yield* noteMode(mode)
    yield* tellMode(mode)
    return true
  })
  yield* isQuiet.pipe(untilTrue, orTooLate(`it did not end what it does in ${patience}. It is asked, and it stays asked`))
  return { state: mode === "stop" ? "stopped" as const : "paused" as const }
})

export interface Asked {
  readonly stop?: boolean | undefined
  readonly pause?: boolean | undefined
}

/** Until it is asked to stop. */
const hold = (path: string) =>
  Effect.scoped(Effect.gen(function*() {
    const { lost } = yield* (yield* Store).lease(supervisorLease, lasts)
    yield* Effect.raceFirst(keepAlive(path), lost)
    return { state: "stopped" as const }
  }))

/**
 * Somebody has it, and it was paused or it was stopping. A person that calls it again takes it out of that. The one that has
 * it may have ended already: then it is of this one.
 */
const goOn = Effect.fnUntraced(function*(path: string) {
  const isOver = Effect.gen(function*() {
    if (yield* isFree) return "free" as const
    return (yield* modeNow) === "run" ? "runs" as const : undefined
  })
  const found = yield* Effect.repeat(isOver, { until: (now) => now !== undefined, schedule: Schedule.spaced("500 millis") }).pipe(
    orTooLate("it did not come out of its pause")
  )
  if (found === "runs") return { state: "running" as const }
  // Two may have called it
  return yield* hold(path).pipe(Effect.catchTag("LeaseTaken", () => Effect.succeed({ state: "running" as const })))
})

export const supervise = Effect.fnUntraced(function*({ pause, stop }: Asked, { _tag }: Caller) {
  const { path } = yield* (yield* Place).project
  if (stop === true) return yield* quiet("stop")
  if (pause === true) return yield* quiet("pause")

  yield* holdPlace(path)
  const before = yield* modeWanted
  // The one of the computer starts by itself, and does not undo what somebody asked
  if (_tag !== "Service") yield* wantMode("run")
  const first = yield* hold(path).pipe(
    Effect.catchTag("LeaseTaken", (taken) => _tag === "Service" || before === "run" ? already(taken) : goOn(path))
  )
  if (first.state === "running") return first
  // Whoever asks it to go on writes it and then looks at who has it, and this one let it go and then reads: one of them sees it
  while ((yield* modeWanted) !== "stop") {
    if ((yield* hold(path).pipe(Effect.catchTag("LeaseTaken", () => Effect.succeed(undefined)))) === undefined) break
  }
  return first
})
