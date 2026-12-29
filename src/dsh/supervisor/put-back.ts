import { Effect } from "effect"
import type { Uuid } from "../../core/schema/ids.ts"
import type { ProjectWrites } from "../../core/services/store.ts"
import { isDone } from "./over.ts"

/**
 * What was given to a session in a turn that did not end well waits again, unless the session had done what it was for:
 * it is about to end, and another one would be opened for what is over. `attempts` is how many times it was given in vain,
 * and is not of the duty: a cut never spends one of those.
 */
export const putBack = Effect.fnUntraced(function*(tx: ProjectWrites, session: Uuid, accepted = true) {
  const row = yield* tx.row("session", { id: session })
  if (row !== undefined && (yield* isDone(tx, row))) {
    yield* tx.update("inbox", { given_to: session, state: "given" }, { state: "done" })
    return
  }
  for (const { address, attempts, message, kind, subject } of yield* tx.rows("inbox", { given_to: session, state: "given" })) {
    // A cut does not repeat a pending's escalation. Only a message dsh refused needs another try.
    if (accepted && kind === "duty.escalated" && subject.startsWith("pending/")) {
      yield* tx.update("inbox", { address, message }, { state: "done" })
      continue
    }
    yield* tx.update("inbox", { address, message }, { state: "waiting", given_to: null, attempts: attempts + 1 })
  }
})
