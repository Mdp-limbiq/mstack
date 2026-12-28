import type { Effect, Schedule } from "effect"
import type { Settings } from "../schema/settings.ts"

/**
 * One thing that the supervisor does without end. Each one is a file, `src/dsh/supervisor/fibers/<name>.ts`, that ends
 * with `export default fiber({ … })`. It is found by its name (`modulesIn`), so another piece adds its own and changes no
 * list. A8 runs them, `src/dsh/supervisor`.
 *
 * It reports the end of each one and starts it again, because in Effect 4 a fiber that fails says nothing. Repeated failures pause it and raise a flag.
 */
export interface FiberFile<R = any> {
  readonly name: string
  /** What stops when it is down, for the flag. */
  readonly holds: string
  /**
   * With `every`, one pass, that is run again. Without it, something that does not end: then coming to its end is a
   * failure too. It handles the errors that it expects, and what it lets out ends it.
   */
  readonly run: Effect.Effect<unknown, unknown, R>
  readonly every?: Schedule.Schedule<unknown> | ((hours: Settings["hours"]) => Schedule.Schedule<unknown>)
  /** Goes on in `supervise --pause`, as the ones of the bus do. */
  readonly while_paused?: boolean
}

export const fiber = <R>(one: FiberFile<R>): FiberFile<R> => one
