import { Effect } from "effect"
import { roleOf } from "../../schema/address.ts"
import { parseDutyId } from "../../schema/duties.ts"
import type { DutyId } from "../../schema/duties.ts"
import type { Sha256 } from "../../schema/ids.ts"
import type { ProjectWrites } from "../../services/store.ts"

/**
 * A duty that passed up comes back to who owed it, in the transaction that keeps what it was told: its messages have new
 * ids, and its attempts start at 0. One that did not pass up, or was given again already, stays as it is.
 */
export const giveAgain = Effect.fnUntraced(function*(tx: ProjectWrites, duty: DutyId, only?: Sha256) {
  for (const { given, revision, waits_for, waits_since } of yield* tx.rows("duty_state", { duty, passed_to: { not: null }, ...(only === undefined ? {} : { revision: only }) })) {
    const { kind, address } = parseDutyId(duty)
    // The reply reaches the holder. A positive given remembers that the giver already heard of this revision.
    if (kind === "pending") {
      yield* tx.update("duty_state", { duty, revision }, { given: given + 1, attempt: 0, passed_to: null })
      continue
    }
    yield* tx.update("duty_state", { duty, revision }, {
      given: given + 1,
      attempt: 0,
      passed_to: null,
      waits_for: null,
      waits_since: null,
      since: tx.at
    })
    const role = roleOf(address)
    // The wait ends here, and nobody else will know since when it was. The ones of the owner's chat are not counted
    if (waits_for === null || waits_since === null || role === "controller") continue
    const seconds = Math.max(0, Date.parse(tx.at) - Date.parse(waits_since)) / 1000
    yield* tx.event({ actor: "supervise", kind: "duty.waited", subject: duty, data: { duty, role, waits_for, seconds } })
  }
})
