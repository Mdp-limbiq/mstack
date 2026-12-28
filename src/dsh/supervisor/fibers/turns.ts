import { Clock, Effect, Stream } from "effect"
import type { Time, Uuid } from "../../../core/schema/ids.ts"
import type { SessionRow, UsageRow, UsePurpose } from "../../../core/schema/tables/index.ts"
import { Accounts } from "../../../core/services/accounts.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Sessions } from "../../../core/services/host.ts"
import type { SessionEvent, TokensUsed } from "../../../core/services/host.ts"
import { Store } from "../../../core/services/store.ts"
import { keepTimes } from "../../../core/telemetry/session-times.ts"
import { Dsh } from "../../roles/dsh.ts"
import { AtWork, freePlace } from "../at-work.ts"
import { settle } from "../settle.ts"

const turnStarted = Effect.fnUntraced(function*(id: Uuid, turn: number) {
  const { busySince, started } = yield* AtWork
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      const row = yield* tx.row("session", { id })
      if (row === undefined) return
      yield* tx.update("session", { id }, { state: "busy", turn, last_seen_at: tx.at })
      yield* tx.event({ actor: row.address, kind: "session.turn-started", subject: row.address, data: { session: id, address: row.address, turn } })
    })
  )
  busySince.set(id, yield* Clock.currentTimeMillis)
  yield* started(id, turn)
})

const usageOf = (
  { account, change, id, model, role }: SessionRow, turn: number, purpose: UsePurpose, tokens: TokensUsed, searches: number, at: Time
): UsageRow => ({
  session: id, turn, purpose, account, model, role, change,
  tokens_in: tokens.in, tokens_cached: tokens.cached, tokens_written: tokens.written, tokens_out: tokens.out, searches, at
})

/** It goes with the last turn that the session had. One of `turn` that comes later does not move when its turn ended. */
const used = Effect.fnUntraced(function*({ purpose, searches, session: id, tokens }: Extract<SessionEvent, { _tag: "Used" }>) {
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      const row = yield* tx.row("session", { id })
      if (row === undefined) return
      const now = usageOf(row, row.turn, purpose, tokens, searches, tx.at)
      const before = yield* tx.row("usage", { session: id, turn: row.turn, purpose })
      yield* tx.put("usage", before === undefined ? now : {
        ...before,
        tokens_in: before.tokens_in + now.tokens_in,
        tokens_cached: before.tokens_cached + now.tokens_cached,
        tokens_written: before.tokens_written + now.tokens_written,
        tokens_out: before.tokens_out + now.tokens_out,
        searches: before.searches + searches
      })
    }))
})

const turnEnded = Effect.fnUntraced(function*({ end, session: id, tokens, turn }: Extract<SessionEvent, { _tag: "TurnEnded" }>) {
  const { ends, refused } = yield* AtWork
  const store = yield* Store
  const { logger } = yield* Dsh
  // A round that did not begin asked nothing of a model, and did nothing
  if (refused.delete(id)) return
  if (end._tag !== "Ended") logger.error(`a turn of ${id} ended as ${end._tag}${"why" in end ? `: ${end.why}` : end._tag === "Quota" ? `: ${end.code ?? "its provider says that its quota ended"}, until ${end.resets_at ?? "nobody knows"}` : ""}`)
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const row = yield* tx.row("session", { id })
      if (row === undefined) return
      yield* tx.update("session", { id }, { tokens: row.tokens + tokens.in + tokens.written + tokens.out, last_seen_at: tx.at })
      yield* tx.put("usage", usageOf(row, turn, "turn", tokens, 0, tx.at))
    })
  )
  ends.set(id, end)
})

/** Now it can be given something. Before that, what its turn did is written, so that nobody gives it twice. */
const isIdle = Effect.fnUntraced(function*(id: Uuid) {
  const { busySince, ends, shortened } = yield* AtWork
  // A message may have started another turn since
  if ((yield* (yield* Sessions).look(id))?.idle === false) return
  const end = ends.get(id)
  if (end !== undefined) {
    yield* settle(id, end)
    ends.delete(id)
    shortened.delete(id)
  }
  busySince.delete(id)
  yield* (yield* Store).transaction((tx) => tx.update("session", { id, state: { in: ["busy", "waiting"] } }, { state: "idle", last_seen_at: tx.at }))
})

const slowDown = Effect.fnUntraced(function*(id: Uuid) {
  const row = yield* (yield* Store).row("session", { id })
  if (row !== undefined) yield* (yield* Accounts).turnEnded(row.account, { _tag: "SlowDown" })
})

/** What an event of a session changes in the store. */
export const keepEvent = Effect.fnUntraced(function*(event: SessionEvent) {
  switch (event._tag) {
    case "TurnStarted":
      return yield* turnStarted(event.session, event.turn)
    case "TurnEnded":
      return yield* turnEnded(event)
    case "Used":
      return yield* used(event)
    case "Timed":
      return yield* keepTimes(event.session, event.times)
    case "Idle":
      return yield* isIdle(event.session)
    case "SlowDown":
      return yield* slowDown(event.session)
    case "Closed":
      return yield* freePlace(event.session)
    case "Compacted":
      return
  }
})

export default fiber({
  name: "turns",
  holds: "knowing how each turn ended",
  while_paused: true,
  run: Effect.gen(function*() {
    const { events } = yield* Sessions
    const { ends } = yield* AtWork
    // What failed the last time that this ran, if it did
    for (const id of [...ends.keys()]) yield* isIdle(id)
    yield* Stream.runForEach(events, keepEvent)
  })
})
