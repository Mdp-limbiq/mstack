import { Effect, Schedule } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import { Processes } from "../../core/services/platform.ts"

/** Undefined when it says something else. A computer with no battery says that it draws from `AC Power` too. */
export const parsePower = (text: string): boolean | undefined => {
  const source = /drawing from '([^']+)'/.exec(text)?.[1]
  return source === undefined ? undefined : source === "AC Power"
}

export const pluggedIn = Effect.gen(function*() {
  const { stdout } = yield* (yield* Processes).run("/usr/bin/pmset", ["-g", "ps"], { env: { LC_ALL: "C" }, timeout: "10 seconds" })
  return parsePower(stdout) ?? (yield* new Unavailable({ needs: "whether it is plugged in", says: "pmset answered something else" }))
})

/**
 * `-s` counts only with the charger, and `-w` ends it with this process, also when nobody could tell it to. If it ends
 * before, because somebody ended it, another one takes its place.
 */
export const keepAwake = Effect.gen(function*() {
  const processes = yield* Processes
  const start = processes.start("/usr/bin/caffeinate", ["-s", "-w", String(process.pid)], { endAfter: "1 second" })
  const { exitCode } = yield* start
  const another = Effect.scoped(Effect.flatMap(start, (one) => one.exitCode)).pipe(
    Effect.catch((error) => Effect.logWarning(`the computer may go to sleep: ${error.message}`))
  )
  yield* Effect.ignore(exitCode).pipe(
    Effect.andThen(Effect.repeat(another, Schedule.spaced("1 second"))),
    Effect.forkScoped
  )
})
