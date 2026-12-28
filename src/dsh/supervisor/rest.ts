import { Effect } from "effect"
import type { Jobs } from "../../core/services/host.ts"
import { defaults } from "../../core/settings.ts"

/**
 * What failed is written, and that wakes the loop that starts it. So it rests first, or one thing that is missing would
 * be tried hundreds of times a minute.
 */
const restMillis = (rules: typeof defaults.duties) => rules.retry_seconds * 1000

/** After a turn that did not end well: twice as long each time, up to the limit. A refused request adds to the conversation. */
export const restAfter = (times: number, rules: typeof defaults.duties) =>
  times === 0 ? 0 : Math.min(restMillis(rules) * 2 ** (times - 1), rules.max_retry_seconds * 1000)

/** For a job: while it rests it has its name, and nobody starts another one. */
export const restIfItFails = <A, E, R>(work: Effect.Effect<A, E, R>, rules = defaults.duties) =>
  Effect.tapError(work, () => Effect.sleep(restMillis(rules)))

/**
 * dsh has a limit of jobs, and one more is refused. The end of any of them is written, and that wakes who starts this one
 * again. Failing here would take down the ones that can start.
 */
export const startOrLater = (jobs: Jobs["Service"], name: string, work: Effect.Effect<void, unknown>) =>
  jobs.start(name, work).pipe(
    Effect.catch((error) => Effect.logWarning(`${name} does not start yet: ${error.message}`)),
    Effect.asVoid
  )
