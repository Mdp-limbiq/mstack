import { Clock, Effect, Stream } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { Sessions } from "../../../core/services/host.ts"
import type { Address } from "../../../core/schema/address.ts"
import type { InboxRow, SessionRow } from "../../../core/schema/tables/index.ts"
import { Store } from "../../../core/services/store.ts"
import { AtWork } from "../at-work.ts"
import { orEvery } from "../ticks.ts"

/** How long a turn goes on after it was told to stop. */
export const patience = 60_000

const tell = Effect.fnUntraced(function*(row: InboxRow, { id }: SessionRow) {
  const store = yield* Store
  const sessions = yield* Sessions
  const { stopped } = yield* AtWork
  const text = yield* store.readText({ path: row.body_path, sha256: row.body_sha256 })
  yield* store.transaction((tx) => tx.update("inbox", { address: row.address, message: row.message, state: "waiting" }, { state: "given", given_to: id }))
  stopped.set(id, { since: yield* Clock.currentTimeMillis, by: row.from_address as Address })
  yield* sessions.steer(id, {
    id: row.message,
    text: `${row.kind} from ${row.from_address}, id ${row.message}. End your turn now, with what you have:\n\n${text.trim()}`
  })
})

/**
 * What does not wait for the end of a turn: a `stop` enters it, and it is cut when it goes on for a minute more. A change
 * that was abandoned, or a sheet that was dropped, cuts it at once, and its session closes because its work ended.
 */
export const stopTurns = Effect.gen(function*() {
  const store = yield* Store
  const sessions = yield* Sessions
  const { ends, stopped } = yield* AtWork
  for (const row of yield* store.rows("inbox", { state: "waiting", wakes: { in: ["enters", "stops"] } }, { order: ["at"] })) {
    const session = yield* store.row("session", { address: row.address, state: "busy" })
    const its = session === undefined ? undefined : yield* sessions.look(session.id)
    const isBusy = session !== undefined && its?.idle === false
    if (row.wakes === "enters") {
      // With no turn to stop it wakes nobody. It is read with what comes next
      if (isBusy) yield* tell(row, session)
      continue
    }
    if (isBusy || (session !== undefined && its !== undefined && !ends.has(session.id))) {
      stopped.set(session.id, { since: yield* Clock.currentTimeMillis, by: undefined })
      yield* sessions.stop(session.id, row.kind === "product.replied" ? `${row.subject} was dropped` : `${row.from_address} abandoned the change`)
    }
    yield* store.transaction((tx) => tx.update("inbox", { address: row.address, message: row.message, state: "waiting" }, { state: "done" }))
  }
  const now = yield* Clock.currentTimeMillis
  for (const [session, { since }] of stopped) {
    if (now - since >= patience && (yield* sessions.look(session))?.idle === false) yield* sessions.stop(session, "it was told to stop, and went on")
  }
})

export default fiber({
  name: "enters",
  holds: "stopping a turn that is running",
  while_paused: true,
  run: Effect.gen(function*() {
    const store = yield* Store
    yield* Stream.runForEach(orEvery(store.changes, Effect.succeed(5_000)), () => stopTurns)
  })
})
