import { Clock, Effect, Stream } from "effect"
import { raiseFlag } from "../../../core/duties/state/raise-flag.ts"
import { runbooksNow } from "../../../core/operators/runbooks.ts"
import type { KnownRunbook } from "../../../core/operators/runbooks.ts"
import { beganAtItsHour } from "../../../core/operators/runs.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Schedules } from "../../../core/services/host.ts"
import { Records } from "../../../core/services/records.ts"
import { Store } from "../../../core/services/store.ts"
import { Dsh } from "../../roles/dsh.ts"
import type { Host } from "../host.ts"
import { restAfter } from "../rest.ts"
import { keepRuns, renew, sessionsOfOperators, tasksOf } from "../runbooks.ts"
import { orEvery } from "../ticks.ts"
import { settings } from "../../../core/settings.ts"

// "Runbooks" in 05-supervisor.md. The hours are of dsh, that wakes the session by itself. Here is which hours there are, that
// each one is a run with a report, and that a conversation ends when what its runbooks say is another thing.

/** What was done with the hours, so that it is done again only when something of it is another one. */
interface Kept {
  prompts: string | undefined
  hours: string | undefined
  /** Each try to open a session that does not open leaves a row, so it is tried less and less. */
  failures: number
  restsUntil: number
}
export const nothingKept = (): Kept => ({ prompts: undefined, hours: undefined, failures: 0, restsUntil: 0 })

const hoursOf = Effect.fnUntraced(function*(runbooks: ReadonlyArray<KnownRunbook>) {
  // A task is for a session, so it goes to the one that takes its place
  const sessions = (yield* sessionsOfOperators).map(({ address, id }) => [address, id])
  return JSON.stringify([tasksOf(runbooks), sessions])
})

const keepHours = Effect.fnUntraced(function*(kept: Kept, runbooks: ReadonlyArray<KnownRunbook>) {
  if ((yield* hoursOf(runbooks)) === kept.hours) return
  yield* (yield* Schedules).set(tasksOf(runbooks))
  // It opens the sessions that were not there
  kept.hours = yield* hoursOf(runbooks)
})

const keepPrompts = Effect.fnUntraced(function*(kept: Kept, runbooks: ReadonlyArray<KnownRunbook>) {
  const commit = yield* (yield* Records).commit
  if (commit === kept.prompts) return
  if (!(yield* renew(new Set(runbooks.map(({ address }) => address))))) kept.prompts = commit
})

export const pass = Effect.fnUntraced(function*(kept: Kept) {
  const runbooks = yield* runbooksNow
  yield* keepRuns(runbooks)
  if (kept.restsUntil > (yield* Clock.currentTimeMillis)) return
  yield* Effect.andThen(keepPrompts(kept, runbooks), keepHours(kept, runbooks)).pipe(
    Effect.andThen(Effect.sync(() => void (kept.failures = 0))),
    Effect.catch((error) =>
      Effect.gen(function*() {
        const { logger } = yield* Dsh
        kept.failures += 1
        kept.restsUntil = (yield* Clock.currentTimeMillis) + restAfter(kept.failures, (yield* settings).duties)
        logger.error(`the hours of the runbooks are not in dsh: ${error.message}`)
        yield* raiseFlag(yield* Store, {
          facts: ["runbooks", error.message],
          subject: "runbooks",
          text: `A runbook with an hour may not run at it, because its session or its task could not be made: ${error.message}\n\nIt is tried again by itself. Look at \`roles\` of the project, where \`operator\` needs its row, and at the \`schedule\` of the runbooks.`
        })
      }))
  )
})

/** dsh began its turn a moment before. */
export const began = Effect.fnUntraced(function*({ due_at, runbook }: Stream.Success<Schedules["Service"]["due"]>) {
  const its = (yield* runbooksNow).find(({ name }) => name === runbook)
  // Its task goes away in the next pass
  if (its === undefined) return
  yield* (yield* Store).transaction((tx) => beganAtItsHour(tx, its.address, { runbook, due_at }))
})

export default fiber<Host>({
  name: "runbooks",
  holds: "running the runbooks at their hour",
  run: Effect.gen(function*() {
    const store = yield* Store
    const { due } = yield* Schedules
    const kept = nothingKept()
    yield* Effect.all([
      Stream.runForEach(due, began),
      // A session that is half opened, or half ended, is of nobody
      Stream.runForEach(orEvery(store.changes, Effect.succeed(30_000)), () => Effect.uninterruptible(pass(kept)))
    ], { concurrency: "unbounded", discard: true })
  })
})
