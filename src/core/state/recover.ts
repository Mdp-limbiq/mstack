import { Effect } from "effect"
import { Store } from "../services/store.ts"

/**
 * What was running when dsh ended, by itself or not. The checks are `interrupted`,
 * and the sessions in a turn are `idle` and `cut`, all in one transaction. Only for who has the lease `supervisor`, and
 * after what was left of the last dsh was ended: a check that still runs would be marked too.
 */
export const markWhatWasCut = Effect.gen(function*() {
  const store = yield* Store
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const checks = yield* tx.rows("check_result", { state: "running" }, { order: ["started_at"] })
      for (const { attempt, started_at, suite, tree_key } of checks) {
        yield* tx.update("check_result", { tree_key, suite, attempt }, { state: "interrupted", ended_at: tx.at })
        // Nobody saw when it ended: these are the seconds until now
        const seconds = Math.max(0, Date.parse(tx.at) - Date.parse(started_at)) / 1000
        yield* tx.event({
          actor: "supervise",
          kind: "check.ended",
          subject: tree_key,
          data: { tree_key, suite, attempt, state: "interrupted", seconds }
        })
      }
      // `waiting` is a turn too: one inside a tool of mstack
      const sessions = yield* tx.rows("session", { state: { in: ["busy", "waiting"] } }, { order: ["address"] })
      for (const { address, id } of sessions) {
        yield* tx.update("session", { id }, { state: "idle", end_reason: "cut" })
        yield* tx.event({ actor: "supervise", kind: "session.cut", subject: address, data: { session: id, address } })
      }
      return { checks, sessions }
    })
  )
})
