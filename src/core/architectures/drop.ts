import { Effect } from "effect"
import type { Call } from "../program/contract.ts"
import type { DatedId } from "../schema/ids.ts"
import type { NewRecord } from "../services/records.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { keepAnswer } from "../stages/work/caller.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdText, refuse } from "../stages/work/refuse.ts"
import { inSection, stateOf } from "./ask.ts"
import { isOpen, noSuchArchitecture } from "./now.ts"
import { goBack, pointsFrom } from "./points.ts"
import { writeHeld } from "./write.ts"

/** Ends one that nobody needs, at any moment before it is decided, with nothing in its place. */
export const dropArchitecture = Effect.fnUntraced(function*({ slug: id, why }: { readonly slug: DatedId; readonly why: string }, { address }: RoleCaller, call: Call) {
  yield* holdText(why, "Say why nobody needs it any more")
  const records = yield* Records

  yield* writeHeld(Effect.gen(function*() {
    const record = yield* records.find("architecture", id)
    if (record === undefined) return yield* noSuchArchitecture(id)
    const { header } = record.value
    if (header.asked_by !== address) {
      return yield* refuse("no-such-architecture", `\`${id}\` is of ${header.asked_by}, who asked for it and may drop it`, `Tell ${header.asked_by} what you think of it, with \`send\``)
    }
    // Nobody has to answer whether it is closed as it is: it would hold every decision that waits after it
    const unasked = (yield* records.list("decision"))
      .filter(({ value }) => value.header.architecture === id && (value.header.state === "asked" || value.header.state === "drafted"))
      .map(({ id: decision, value }): NewRecord => ({ kind: "decision", id: decision, rev: value.header.rev, value: { ...value, header: { ...value.header, state: "withdrawn" } } }))
    const reason = inSection(`Dropped by ${address}: ${why.trim()}`).trim()
    if (!isOpen(record)) {
      // One that was dropped before this was done still has its question: dropping it again takes the question back
      if (header.state === "superseded" && under(record.value, "Dropped") !== "" && unasked.length > 0) {
        return { records: unasked, removes: [], message: `Take back the question of the architecture ${id}`, by: address }
      }
      // This same call was cut after it wrote the record
      if (header.state === "superseded" && under(record.value, "Dropped").endsWith(reason)) return undefined
      return yield* refuse("no-such-architecture", `\`${id}\` is \`${header.state}\` already`, "There is nothing to drop")
    }
    const points = yield* goBack(yield* pointsFrom(id))
    return {
      records: [{
        kind: "architecture",
        id,
        rev: header.rev,
        value: {
          ...record.value,
          header: { ...header, state: "superseded" },
          sections: [...record.value.sections, { heading: "Dropped", text: inSection(reason) }]
        }
      }, ...points.records, ...unasked],
      removes: points.removes,
      message: `Drop the architecture ${id}`,
      by: address
    }
  }))

  const output = stateOf(yield* records.get("architecture", id))
  yield* (yield* Store).transaction((tx) => keepAnswer(tx, call, output))
  return output
})
