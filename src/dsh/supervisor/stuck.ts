import { Clock, Effect } from "effect"
import { raiseFlag } from "../../core/duties/state/raise-flag.ts"
import type { Address } from "../../core/schema/address.ts"
import { Store } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { settings } from "../../core/settings.ts"
import { AtWork } from "./at-work.ts"
import { tellOwner } from "../../core/duties/state/tell-owner.ts"
import { textsForOwner } from "./owner.ts"
import { ctoAbove } from "./task.ts"

// What fails time after time for one address is tried for ever, and a log is read by nobody. So somebody is told, once in
// each streak.

type What = "giving" | "turn"

const says: Readonly<Record<What, string>> = {
  giving: "What waits for it cannot be given to it",
  turn: "Each of its turns fails, and what it was given waits again"
}

const tell = Effect.fnUntraced(function*(what: What, address: Address, since: number, why: string, most: number) {
  const to = yield* ctoAbove(address)
  if (to !== undefined) {
    return yield* raiseFlag(yield* Store, {
      facts: ["stuck", what, address, new Date(since).toISOString()],
      subject: address,
      text: `${address} does nothing since ${new Date(since).toISOString()}. ${says[what]}, ${most} times in a row. It is tried again by itself. The last time:\n\n${why}`,
      to
    })
  }
  // Nobody above it settles a flag
  return yield* tellOwner({ kind: "stopped", name: address, since, ...(yield* textsForOwner).generalCtoStuck })
})

export const failedAgain = Effect.fnUntraced(function*(what: What, address: Address, why: string) {
  const { failing } = yield* AtWork
  const { logger } = yield* Dsh
  const { since, times } = failing[what].get(address) ?? { since: yield* Clock.currentTimeMillis, times: 0 }
  failing[what].set(address, { since, times: times + 1 })
  const { duties } = yield* settings
  const most = what === "giving" ? duties.delivery_failures : duties.turn_failures
  if (times + 1 < most) return
  // Also after the first time that it is told: that one may have failed too, and the same streak is told once
  yield* tell(what, address, since, why, most).pipe(
    Effect.catch((error) => Effect.sync(() => logger.error(`nobody was told that ${address} does nothing: ${error.message}`)))
  )
})

export const wentWell = (what: What, address: Address) => Effect.map(AtWork, ({ failing }) => void failing[what].delete(address))
