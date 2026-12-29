import { Clock, Effect, Schedule } from "effect"
import { randomUUID } from "node:crypto"
import { Refused } from "../core/schema/errors.ts"
import type { Time } from "../core/schema/ids.ts"
import { MachineStore } from "../core/services/store.ts"
import { betweenTries } from "./follow.ts"
import { lineIsOut, needsLine } from "./line-out.ts"
import { timeAfter, waitLooking } from "./wakes.ts"

// `mstack wait`: a command of the chat that ends when something needs it, and spends nothing until then.

export const waitLease = (chat: string): string => `wait/${chat}`
export const renewsEvery = "30 seconds"
const lasts = "90 seconds"
/** Three leases of the notifier give it time to restart. */
const restartWithin = "90 seconds"
/** A chat that is at work reads the line of a wait after its turn. By then it may have another wait, that keeps quiet for this long. */
const lineLasts = "10 minutes"

const noNotifier = () => new Refused({
  rule: "no-notifier",
  says: "The notifier of this computer is not running, so nothing would wake this chat",
  satisfy: "Read `mstack inbox` now and at each turn, and tell the owner: `mstack setup --install` makes the computer start the notifier, and `mstack notifier` runs it in a terminal"
})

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

  let restartBy: Time | undefined
  // Only a new wait takes the lease from the one before it.
  const hold = (first: boolean) => machine.transaction((tx) =>
    Effect.gen(function*() {
      if (!first) {
        const its = yield* tx.row("lease", { name })
        if (its !== undefined && its.holder !== holder) return
      }
      const notifier = yield* tx.row("lease", { name: "notifier", expires_at: { after: tx.at } })
      if (notifier === undefined) {
        restartBy ??= timeAfter(tx.at, restartWithin)
        if (first || tx.at >= restartBy) return yield* noNotifier()
      } else restartBy = undefined
      yield* tx.put("lease", { name, holder, expires_at: timeAfter(tx.at, lasts) })
    })
  )
  yield* Effect.acquireRelease(
    hold(true),
    () => Effect.ignore(machine.transaction((tx) => tx.remove("lease", { name, holder })))
  )
  // A store that did not answer says nothing about whether the notifier is running.
  const renewing = hold(false).pipe(Effect.catchTag("Unavailable", () => Effect.void), Effect.delay(renewsEvery), Effect.forever)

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
  return yield* Effect.raceFirst(woken, renewing)
}, Effect.scoped)
