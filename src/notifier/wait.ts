import { Clock, Effect, Schedule } from "effect"
import { randomUUID } from "node:crypto"
import { MachineStore } from "../core/services/store.ts"
import { betweenTries } from "./follow.ts"
import { lineIsOut, needsLine } from "./line-out.ts"
import { timeAfter, waitLooking } from "./wakes.ts"

// `mstack wait`: a command of the chat that ends when something needs it, and spends nothing until then.

export const waitLease = (chat: string): string => `wait/${chat}`
export const renewsEvery = "30 seconds"
const lasts = "90 seconds"
/** A chat that is at work reads the line of a wait after its turn. By then it may have another wait, that keeps quiet for this long. */
const lineLasts = "10 minutes"

/**
 * Whether a wait of this chat is alive. One that was killed looks alive until its lease ends, so whoever has the list of
 * the commands of the chat asks that first.
 */
export const isWaiting = Effect.fnUntraced(function*(chat: string) {
  const its = yield* (yield* MachineStore).row("lease", { name: waitLease(chat) })
  return its !== undefined && Date.parse(its.expires_at) > (yield* Clock.currentTimeMillis)
})

/**
 * `projectsNow`: the ones of this controller, or undefined when another chat has its place. What waits for one that it left
 * behind would wake it without end. It is asked each time, because a wait lasts for days: `/clear` gives the chat another
 * id and leaves this running, and the application would show it as the wait of the new one.
 */
export const waitForWake = Effect.fnUntraced(function*<E, R>(chat: string, projectsNow: Effect.Effect<ReadonlyArray<string> | undefined, E, R>) {
  const machine = yield* MachineStore
  const name = waitLease(chat)
  const holder = `wait/${randomUUID()}`

  // The newest one takes it from the one before, so it is not the `lease` of the store, that respects who has it
  yield* Effect.acquireRelease(
    machine.transaction((tx) => tx.put("lease", { name, holder, expires_at: timeAfter(tx.at, lasts) })),
    () => Effect.ignore(machine.transaction((tx) => tx.remove("lease", { name, holder })))
  )
  const renew = machine.transaction((tx) =>
    Effect.gen(function*() {
      const its = yield* tx.row("lease", { name })
      if (its !== undefined && its.holder !== holder) return
      yield* tx.put("lease", { name, holder, expires_at: timeAfter(tx.at, lasts) })
    })
  )
  // Its end would wake the chat for nothing, so what fails here is tried again
  const renewing = Effect.sleep(renewsEvery).pipe(Effect.andThen(Effect.ignore(renew)), Effect.repeat(Schedule.forever))

  const look = Effect.gen(function*() {
    const its = yield* machine.row("lease", { name })
    if (its !== undefined && its.holder !== holder) return "replaced" as const
    const projects = yield* projectsNow
    if (projects === undefined) return "replaced" as const
    const row = yield* needsLine(chat, projects)
    if (row === undefined) return undefined
    yield* lineIsOut(chat, row, lineLasts)
    return "needed" as const
  })
  const woken = waitLooking(look, betweenTries).pipe(Effect.retry(Schedule.spaced(renewsEvery)))
  return yield* Effect.raceFirst(woken, Effect.andThen(renewing, Effect.never))
}, Effect.scoped)
