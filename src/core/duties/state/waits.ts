import { Effect } from "effect"
import { roleOf } from "../../schema/address.ts"
import { parseDutyId } from "../../schema/duties.ts"
import type { WaitsFor } from "../../schema/duties.ts"
import type { DutyStateRow } from "../../schema/tables/index.ts"
import type { OwedNow } from "../../services/duties.ts"
import type { ProjectWrites } from "../../services/store.ts"

type Known = Pick<OwedNow, "id" | "revision" | "since">

/** The row of a duty, as it is when nothing was tried yet. */
export const rowOf = ({ id, revision, since }: Known): DutyStateRow => ({
  duty: id,
  revision,
  since,
  given: 0,
  attempt: 0,
  waits_for: null,
  waits_since: null,
  passed_to: null
})

/** The event of a wait that ends. Nobody else knows since when it was. The ones of the owner's chat are not counted. */
const ended = Effect.fnUntraced(function*(tx: ProjectWrites, { duty, waits_for, waits_since }: DutyStateRow) {
  const role = roleOf(parseDutyId(duty).address)
  if (waits_for === null || waits_since === null || role === "controller") return
  const seconds = Math.max(0, Date.parse(tx.at) - Date.parse(waits_since)) / 1000
  yield* tx.event({ actor: "supervise", kind: "duty.waited", subject: duty, data: { duty, role, waits_for, seconds } })
})

/**
 * Writes what a duty waits for, or that it waits for nothing. The same reason keeps its hour. Gives whether it changed. One
 * that passed up or was tried again since `duty` was read has its own wait, that is newer.
 */
export const keepWait = Effect.fnUntraced(function*(tx: ProjectWrites, duty: Known & Pick<OwedNow, "given" | "attempt" | "passed_to">, waits_for: WaitsFor | null) {
  const row = yield* tx.row("duty_state", { duty: duty.id, revision: duty.revision })
  if ((row?.waits_for ?? null) === waits_for) return false
  if (row !== undefined && (row.given !== duty.given || row.attempt !== duty.attempt || row.passed_to !== duty.passed_to)) return false
  if (row !== undefined) yield* ended(tx, row)
  yield* tx.put("duty_state", { ...(row ?? rowOf(duty)), waits_for, waits_since: waits_for === null ? null : tx.at })
  return true
})

/** A duty that is over waits for nothing, and nobody else has it. */
export const endWait = Effect.fnUntraced(function*(tx: ProjectWrites, { duty, revision }: Pick<DutyStateRow, "duty" | "revision">) {
  const row = yield* tx.row("duty_state", { duty, revision })
  if (row === undefined || (row.waits_for === null && row.passed_to === null)) return
  yield* ended(tx, row)
  yield* tx.update("duty_state", { duty, revision }, { waits_for: null, waits_since: null, passed_to: null })
})
