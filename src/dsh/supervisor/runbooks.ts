import { Effect } from "effect"
import type { Address } from "../../core/schema/address.ts"
import type { SessionRow } from "../../core/schema/tables/index.ts"
import { flagsFor } from "../../core/operators/flags.ts"
import type { KnownRunbook } from "../../core/operators/runbooks.ts"
import { askedByFlag, givenRuns } from "../../core/operators/runs.ts"
import type { ScheduledTask } from "../../core/services/host.ts"
import { Sessions } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { AtWork } from "./at-work.ts"
import { endConversation, promptOf } from "./session-of.ts"

// What the supervisor does with the runbooks of the records, beside giving their duties.

/** The ones that dsh wakes by itself. */
export const tasksOf = (runbooks: ReadonlyArray<KnownRunbook>): ReadonlyArray<ScheduledTask> =>
  runbooks.flatMap(({ address, name, schedule }) => schedule === null ? [] : [{ runbook: name, address, ...schedule }])

export const sessionsOfOperators = Effect.flatMap(Store, (store) =>
  store.rows("session", { role: "operator", state: { not: "ended" } }, { order: ["address"] }))

/** A run for each flag that asks for a runbook, and which session has each run. */
export const keepRuns = Effect.fnUntraced(function*(runbooks: ReadonlyArray<KnownRunbook>) {
  const store = yield* Store
  const flags = yield* flagsFor(store, runbooks.map(({ name }) => name))
  for (const { flag, runbook } of flags) {
    if ((yield* store.row("runbook_run", { runbook, due_at: flag.at })) !== undefined) continue
    yield* store.transaction((tx) => askedByFlag(tx, runbook, flag.at))
  }
  const running = yield* givenRuns(store, runbooks)
  if (running.length === 0) return
  yield* store.transaction((tx) =>
    Effect.forEach(running, ({ due_at, runbook, session }) =>
      tx.update("runbook_run", { runbook, due_at, state: "due" }, { state: "running", session }), { discard: true }))
})

const isAtRest = Effect.fnUntraced(function*({ id }: SessionRow) {
  const row = yield* (yield* Store).row("session", { id })
  return row?.state === "idle" && !(yield* AtWork).goals.has(id) && (yield* (yield* Sessions).look(id))?.idle !== false
})

/**
 * The runbooks are in the system part of the prompt, that does not change while a conversation lasts. One that has others
 * now ends, so that nobody follows a step that was taken away. Gives whether one is at work, and has to be looked at again.
 */
export const renew = Effect.fnUntraced(function*(addresses: ReadonlySet<Address>) {
  const { opening } = yield* AtWork
  let isLeft = false
  for (const row of yield* sessionsOfOperators) {
    const isNobody = !addresses.has(row.address)
    if (!isNobody && (yield* promptOf(row)).sha256 === row.brief_sha256) continue
    // Nobody opens it, or gives it a turn of dsh, between the look and its end
    const ended = yield* opening.withPermit(Effect.gen(function*() {
      if (!(yield* isAtRest(row))) return false
      yield* endConversation(row, isNobody ? "no runbook has its area" : "its runbooks changed")
      return true
    }))
    if (!ended) isLeft = true
  }
  return isLeft
})

