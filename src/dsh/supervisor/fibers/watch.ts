import { Clock, Effect, Schedule } from "effect"
import { raiseFlag } from "../../../core/duties/state/raise-flag.ts"
import type { SessionRow } from "../../../core/schema/tables/index.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Sessions } from "../../../core/services/host.ts"
import type { SessionNow } from "../../../core/services/host.ts"
import { Store } from "../../../core/services/store.ts"
import { Dsh } from "../../roles/dsh.ts"
import { AtWork } from "../at-work.ts"
import { putBack } from "../put-back.ts"
import { ctoAbove } from "../task.ts"
import { settings } from "../../../core/settings.ts"

const minute = 60_000

/** Its turn is cut, and what it was given is given again. One that does not let itself be cut is closed. */
const cut = Effect.fnUntraced(function*({ address, id }: SessionRow) {
  const sessions = yield* Sessions
  const { logger } = yield* Dsh
  const minutes = (yield* settings).duties.silent_minutes
  const time = minutes === 60 ? "an hour" : `${minutes} minutes`
  logger.error(`${address} did nothing for ${time} in its turn, so it is cut and starts again`)
  yield* sessions.stop(id, `nothing happened in it for ${time}`).pipe(
    Effect.timeoutOrElse({ duration: "1 minute", orElse: () => sessions.close(id) }),
    Effect.catchTag("NotOpen", () => Effect.void)
  )
})

const flagLong = Effect.fnUntraced(function*({ address, change, id, turn }: SessionRow) {
  const minutes = (yield* settings).duties.long_turn_minutes
  const to = yield* ctoAbove(address)
  if (to === undefined) return
  yield* raiseFlag(yield* Store, {
    facts: ["long turn", id, String(turn)],
    subject: change ?? address,
    text: `The turn of ${address} has been running for at least ${minutes} minutes. Look at what it does. If it is lost, stop it with \`mstack send ${address} --stop\`.`,
    to
  })
})

/** dsh took a message and began no turn. */
const lostMessage = Effect.fnUntraced(function*(row: SessionRow, now: SessionNow, at: number, seconds: number) {
  const store = yield* Store
  const { busySince } = yield* AtWork
  if (row.last_seen_at === null || at - Math.max(Date.parse(row.last_seen_at), Date.parse(now.last_event_at), busySince.get(row.id) ?? 0) < seconds * 1000) return
  if ((yield* store.row("inbox", { given_to: row.id, state: "given" })) === undefined && row.state === "idle") return
  yield* store.transaction((tx) => Effect.andThen(putBack(tx, row.id), tx.update("session", { id: row.id }, { state: "idle" })))
  busySince.delete(row.id)
})

export const watchSessions = Effect.gen(function*() {
  const store = yield* Store
  const sessions = yield* Sessions
  const { busySince, ends } = yield* AtWork
  const { silent_minutes, long_turn_minutes, lost_seconds } = (yield* settings).duties
  const at = yield* Clock.currentTimeMillis
  for (const row of yield* store.rows("session", { state: { in: ["busy", "idle"] } })) {
    const now = yield* sessions.look(row.id)
    if (now === undefined) continue
    if (now.idle) {
      if (!ends.has(row.id)) yield* lostMessage(row, now, at, lost_seconds)
      continue
    }
    const since = busySince.get(row.id)
    if (!now.tool_running && at - Math.max(Date.parse(now.last_event_at), since ?? 0) >= silent_minutes * minute) yield* cut(row)
    else if (since !== undefined && at - since >= long_turn_minutes * minute) yield* flagLong(row)
  }
})

export default fiber({
  name: "watch",
  holds: "finding a session that is stuck",
  while_paused: true,
  every: Schedule.spaced("1 minute"),
  run: watchSessions
})
