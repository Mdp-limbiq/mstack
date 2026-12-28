import { Clock, Effect, Exit, Schedule } from "effect"
import { join } from "node:path"
import { copyOfTheNight } from "../../../core/state/nightly.ts"
import { stateFolder } from "../../../core/state/index.ts"
import { Place } from "../../../core/program/place.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Files } from "../../../core/services/platform.ts"
import { Jobs } from "../../../core/services/host.ts"
import type { Host } from "../host.ts"
import { startOrLater } from "../rest.ts"
import { runProgram } from "../run-program.ts"

/** The first time of each day. A computer that was off at night makes it when it is on. */
const oneNight = Effect.fnUntraced(function*(state: string, day: string) {
  if ((yield* (yield* Files).info(join(state, "copies", `${day}.db`))) === undefined) yield* copyOfTheNight
})
/** The last day when `cleanup` ended, well or not. dsh may be killed between the copy and it, or while it works. */
const cleanedPath = (state: string) => join(state, "cleaned")

export default fiber<Host>({
  name: "nights",
  holds: "the copy of each night, and `cleanup` after it",
  while_paused: true,
  every: (hours) => Schedule.spaced(hours.night_minutes * 60_000),
  run: Effect.gen(function*() {
    const files = yield* Files
    const state = stateFolder((yield* (yield* Place).project).path)
    const day = new Date(yield* Clock.currentTimeMillis).toISOString().slice(0, 10)
    yield* oneNight(state, day)
    if ((yield* files.readIfThere(cleanedPath(state)))?.trim() === day) return
    const services = yield* Effect.context<Host>()
    const isDone = files.write(cleanedPath(state), `${day}\n`)
    const work = Effect.provideContext(runProgram("cleanup", {}), services)
    // One that fails is said, and it is of the next night
    yield* startOrLater(yield* Jobs, "cleanup", Effect.onExit(work, (exit) => Exit.hasInterrupts(exit) ? Effect.void : isDone))
  })
})
