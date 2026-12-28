import { Effect, Schedule, SubscriptionRef } from "effect"
import { Sessions } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { AtWork } from "./at-work.ts"
import type { Mode } from "./at-work.ts"
import { saveAll } from "./save-all.ts"
import { dropGoal } from "./settle.ts"
import { modeWanted, noteMode, tellMode } from "./wanted.ts"

/** How long the turns that are running may go on. */
const patience = "2 minutes"

const nobodyWorks = Effect.flatMap(Store, (store) =>
  Effect.map(store.row("session", { state: { in: ["busy", "waiting", "starting"] } }), (row) => row === undefined ? true : undefined))

const untilWithdrawn = (wanted: Mode) =>
  modeWanted.pipe(Effect.map((now) => now !== wanted), Effect.repeat({ until: (is) => is, schedule: Schedule.spaced("1 second") }))

/** Nobody is given anything from now on. The turns end, or are cut and given again later, and what they did is saved. */
export const beQuiet = Effect.fnUntraced(function*(wanted: Exclude<Mode, "run">) {
  const store = yield* Store
  const sessions = yield* Sessions
  const { goals, mode } = yield* AtWork
  const { logger } = yield* Dsh
  yield* SubscriptionRef.set(mode, wanted)
  for (const session of [...goals.keys()]) yield* dropGoal(session)
  const isWithdrawn = yield* store.waitFor(nobodyWorks).pipe(
    Effect.as(false),
    Effect.raceFirst(untilWithdrawn(wanted)),
    Effect.timeoutOrElse({ duration: patience, orElse: () => Effect.succeed(false) })
  )
  // Somebody asked for something else, and nobody was cut yet
  if (isWithdrawn) return
  for (const { idle, session } of yield* sessions.all) {
    if (!idle) yield* sessions.stop(session, `mstack ${wanted === "stop" ? "stops" : "pauses"}`).pipe(Effect.ignore)
  }
  // What was cut is written by the fiber that hears how each turn ends
  yield* store.waitFor(nobodyWorks).pipe(Effect.timeoutOrElse({ duration: "10 seconds", orElse: () => Effect.void }))
  yield* saveAll
  yield* noteMode(wanted)
  yield* tellMode(wanted)
  logger.warn(`mstack is quiet, because of \`supervise --${wanted}\``)
  // `supervise` waits for a change of the store
  yield* store.transaction((tx) => tx.update("service", { name: "dsh" }, { seen_at: tx.at }))
})
