import { Effect } from "effect"
import type { BatchId, ChangeName } from "../schema/ids.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeNow } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { ProjectWrites } from "../services/store.ts"
import { queueNow } from "./approve.ts"
import { finishPrepared } from "./prepared.ts"

// Who goes in next: up to eight changes together, or one alone when the batch that had it failed.

/** How many changes one run of the checks covers. */
const most = 8

/** The first ones of the queue whose `after` are merged, oldest approval first. */
const firstOfQueue = Effect.gen(function*() {
  const records = yield* Records
  const store = yield* Store
  const first: Array<ChangeNow> = []
  for (const now of yield* queueNow) {
    if (first.length === most) break
    const { after } = (yield* records.get("change", now.facts.change.name)).value.header
    const merged = after.length === 0 ? [] : yield* store.rows("change", { name: { in: after }, state: "merged" })
    if (merged.length === new Set(after).size) first.push(now)
  }
  return first
})

/** The checks of the batch failed. It holds its changes until each one had its turn, also when the pass is cut meanwhile. */
export const goOneByOne = Effect.fnUntraced(function*(batch: BatchId, changes: ReadonlyArray<ChangeName>) {
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.update("batch", { id: batch }, { state: "one_by_one" })
      yield* tx.event({ actor: "merge", kind: "batch.failed", subject: batch, data: { batch, changes } })
    })
  )
})

/** These had their turn, in a batch of their own or not at all. The one that failed ends with the last of its changes. */
export const endTurn = Effect.fnUntraced(function*(tx: ProjectWrites, changes: ReadonlyArray<ChangeName>, ended: Array<BatchId>) {
  for (const { id } of yield* tx.rows("batch", { state: "one_by_one" })) {
    yield* tx.update("batch_member", { batch: id, change: { in: changes }, result: "waiting" }, { result: "put_back" })
    if ((yield* tx.row("batch_member", { batch: id, result: "waiting" })) === undefined) {
      yield* tx.update("batch", { id }, { state: "failed" })
      ended.push(id)
    }
  }
})

/** The next one of a batch that failed, in its order. One that is no longer what was approved has no turn. */
const nextAlone = Effect.gen(function*() {
  const store = yield* Store
  const stages = yield* Stages
  for (const { id } of yield* store.rows("batch", { state: "one_by_one" }, { order: ["at"] })) {
    for (const { change, submission } of yield* store.rows("batch_member", { batch: id, result: "waiting" }, { order: ["position"] })) {
      const now = yield* stages.of(change)
      if (now.stage === "queued" && now.facts.last?.number === submission) return now
      const ended: Array<BatchId> = []
      yield* store.transaction((tx) => endTurn(tx, [change], ended))
      yield* finishPrepared([], ended)
    }
  }
  return undefined
})

/** The changes that go in now, in their order. None when nothing that waits can go in. */
export const nextTurn = Effect.gen(function*() {
  const alone = yield* nextAlone
  return alone === undefined ? yield* firstOfQueue : [alone]
})
