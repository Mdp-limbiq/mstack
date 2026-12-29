import { Effect, Schema } from "effect"
import type { Call } from "../../program/contract.ts"
import { Place } from "../../program/place.ts"
import type { Address } from "../../schema/address.ts"
import type { ChangeName, Uuid } from "../../schema/ids.ts"
import { Store } from "../../services/store.ts"
import type { ProjectTables, Reads } from "../../services/store.ts"
import { finishPrepared } from "../../tree/prepared.ts"
import { noSuchChange } from "../facts/read.ts"
import { holdChange, keepAnswer } from "./caller.ts"
import { batchThatHolds, closeRows, GivenUp, putBack, recordsOf, saveWork, saysWithout, takeOut } from "./giving-up.ts"
import { dataOf, isUnfinished } from "./intent.ts"
import { nowAsTime } from "./plan.ts"
import { holdText, refuse } from "./refuse.ts"
import { writeFresh } from "./write.ts"

/** From the intent to the end: the record with the item and the log, and then the row and the messages. */
export const finishGivingUp = Effect.fnUntraced(function*(intent: Uuid, one: GivenUp, call?: Call) {
  const store = yield* Store
  yield* writeFresh(Effect.map(recordsOf(one), (records) => records === undefined ? undefined : { ...records, message: `Abandon ${one.change}`, by: one.by })).pipe(
    // A record that is refused now is refused each time
    Effect.tapError((error) => error._tag === "Refused" ? store.transaction((tx) => Effect.andThen(putBack(tx, one.change), tx.settle(intent))) : Effect.void)
  )
  const output = { change: one.change, saved: one.saved === null ? "It had no work to save" : [one.saved.ref, saysWithout(one.saved.without ?? [])].filter((text) => text !== "").join(". ") }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if (yield* isUnfinished(tx, intent)) yield* closeRows(tx, one)
      yield* tx.settle(intent)
      if (call !== undefined) yield* keepAnswer(tx, call, output)
    })
  )
  yield* finishPrepared([one.change])
  return output
})

const toAbandon = Effect.fnUntraced(function*(name: ChangeName) {
  const change = yield* (yield* Store).row("change", { name })
  if (change === undefined) return yield* noSuchChange(name)
  if (change.state === "opening") return yield* noSuchChange(name, `${name} is being opened`)
  if (change.state === "abandoned") return yield* noSuchChange(name, `${name} was abandoned already`)
  if (change.state === "open") return change
  return yield* refuse("already-merged", `${name} is \`${change.state}\``, "Undo it with `mstack open <name> --undo`")
})

const holdNoBatch = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, name: ChangeName) {
  const batch = yield* batchThatHolds(reads, name)
  if (batch !== undefined) return yield* refuse("in-a-batch", `${name} is in the batch ${batch.id}, that is being checked`, "Wait for its result")
})

export const abandonChange = Effect.fnUntraced(function*(name: ChangeName, reason: string, by: Address, call: Call) {
  const store = yield* Store
  const cut = yield* store.row("intent", { kind: "abandon", subject: name, done_at: null })
  if (cut !== undefined) {
    const known = yield* store.row("change", { name })
    if (known !== undefined) yield* holdChange(by, known)
    return yield* finishGivingUp(cut.id, yield* dataOf(GivenUp, cut), call)
  }
  const change = yield* toAbandon(name)
  yield* holdChange(by, change)
  yield* holdText(reason, "Say why. Whoever tries again reads it first")
  yield* holdNoBatch(store, name)
  const { path } = yield* (yield* Place).project
  const saved = yield* saveWork(path, change)
  const one: GivenUp = { change: name, by, at: yield* nowAsTime, reason, saved }
  const data = yield* Schema.encodeEffect(GivenUp)(one).pipe(Effect.orDie)
  const intent = yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const now = yield* tx.row("change", { name })
      if (now?.state !== "open") return yield* noSuchChange(name, `${name} ended meanwhile`)
      yield* holdNoBatch(tx, name)
      yield* takeOut(tx, name)
      return yield* tx.intend({ kind: "abandon", subject: name, data })
    })
  )
  return yield* finishGivingUp(intent, one, call)
})
