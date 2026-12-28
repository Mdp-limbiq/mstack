import { Effect, Schedule } from "effect"
import { dirname, join } from "node:path"
import { Files, Processes } from "../../../core/services/platform.ts"
import type { RunningProcess } from "../../../core/services/platform.ts"
import { Store } from "../../../core/services/store.ts"
import { modeNow, modeWanted, tellMode } from "../wanted.ts"
import { DshProgram } from "./dsh-program.ts"
import { endLeft, hostMark } from "./left.ts"

/** For the plugin to load, with its recovery after it. */
const toLoad = "30 seconds"
const between = "10 seconds"
/** A minute: the plugin writes its row every ten seconds. */
const mostWithNoWord = 6
/** Two minutes for the turns, and the saves after them. */
const toBeQuiet = "4 minutes"

export const logOf = (project: string) => join(project, ".mstack", "logs", "dsh.log")

const seenBy = ({ pid }: RunningProcess) =>
  Effect.flatMap(Store, (store) => Effect.map(store.row("service", { name: "dsh", pid }), (row) => row?.seen_at ?? undefined))

/**
 * Ends with why this dsh is no use. It counts the looks and not the minutes of the clock: after a night asleep the row is
 * old, and dsh is well.
 */
const untilItIsSilent = Effect.fnUntraced(function*(dsh: RunningProcess) {
  const store = yield* Store
  const first = yield* store.waitFor(seenBy(dsh)).pipe(
    Effect.timeoutOrElse({ duration: toLoad, orElse: () => Effect.succeed(undefined) })
  )
  if (first === undefined) return `the plugin of mstack gave no sign of life in ${toLoad}`
  let last: string | undefined = first
  let silent = 0
  while (silent < mostWithNoWord) {
    yield* Effect.sleep(between)
    const now = yield* seenBy(dsh)
    silent = now === last ? silent + 1 : 0
    last = now
  }
  return "the plugin of mstack gave no sign of life for a minute"
})

const untilTrue = <E, R>(look: Effect.Effect<boolean, E, R>) => Effect.repeat(look, { until: (now) => now, schedule: Schedule.spaced("1 second") })
const isStopWanted = Effect.map(modeWanted, (wanted) => wanted === "stop")

/**
 * Asked to stop, and the plugin did what it had to do before. If it does not answer, dsh ends all the same. Somebody may
 * ask it to go on meanwhile, and then it goes on.
 */
export const untilStopped = Effect.gen(function*() {
  do {
    yield* untilTrue(isStopWanted)
    yield* untilTrue(Effect.gen(function*() {
      return !(yield* isStopWanted) || (yield* modeNow) === "stop"
    })).pipe(Effect.timeoutOrElse({ duration: toBeQuiet, orElse: () => Effect.void }))
  } while (!(yield* isStopWanted))
})

/** A dsh from its start to its end, with what was left before it ended first. Gives why it ended, or nothing when it was asked to. */
export const oneLife = Effect.fnUntraced(function*(project: string) {
  const left = yield* endLeft(project)
  if (left > 0) yield* Effect.logWarning(`${left} programs of an earlier dsh were still there, and they were ended`)
  const { args, env, program } = yield* (yield* DshProgram).prepare
  yield* (yield* Files).makeFolder(dirname(logOf(project)))
  // What an earlier one said is not true of this one
  yield* tellMode("run")
  const dsh = yield* (yield* Processes).start(program, args, { cwd: project, cleanEnv: true, env: { ...env, ...hostMark(project) }, logTo: logOf(project), endAfter: "10 seconds" })
  const ended = Effect.map(dsh.exitCode, (code) => `dsh ended with ${code}`)
  return yield* Effect.raceAllFirst([ended, untilItIsSilent(dsh), Effect.as(untilStopped, undefined)])
}, Effect.scoped)
