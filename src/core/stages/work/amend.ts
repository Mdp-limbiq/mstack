import { Effect } from "effect"
import type { Call } from "../../program/contract.ts"
import type { Address } from "../../schema/address.ts"
import { Records } from "../../services/records.ts"
import type { NewRecord } from "../../services/records.ts"
import { Stages } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { noSuchChange } from "../facts/read.ts"
import { holdChange, keepAnswer } from "./caller.ts"
import { holdTexts } from "./opening.ts"
import { askedOf } from "./plan.ts"
import type { Given } from "./plan.ts"
import { refuse } from "./refuse.ts"
import { writeFresh } from "./write.ts"

/** Corrects what an open change says of itself. The earlier text stays in the history of the records. */
export const amend = Effect.fnUntraced(function*({ goal, left_out, name, proof }: Given, by: Address, call: Call) {
  const { facts: { change }, stage } = yield* (yield* Stages).of(name)
  yield* holdChange(by, change)
  if (stage === "abandoned") return yield* noSuchChange(name, `${name} was abandoned`)
  if (stage === "queued" || stage === "merged") {
    return yield* refuse("already-approved", `${name} was approved for what it says now`, "Open another change with what is missing")
  }
  const fields = Object.entries({ goal, left_out, proof }).flatMap(([key, text]) => (text === undefined ? [] : [[key, text] as const]))
  const empty = fields.filter(([, text]) => text.trim() === "").map(([key]) => `\`${key}\``)
  if (fields.length === 0 || empty.length > 0) {
    return yield* refuse("empty-field", empty.length === 0 ? "nothing was given" : `${empty.join(", ")} is empty`, "Give `goal`, `left_out` or `proof`, with its new text")
  }
  yield* writeFresh(Effect.gen(function*() {
    const { value } = yield* (yield* Records).get("change", name)
    const header = { ...value.header, ...Object.fromEntries(fields) }
    yield* holdTexts(header)
    const one: NewRecord = { kind: "change", id: name, rev: value.header.rev, value: { ...value, header } }
    return { records: [one], message: `Correct what ${name} says of itself`, by }
  }))
  const output = {
    change: name,
    workspace: (yield* Workspaces).folderOf(change.writer),
    writer: change.writer as string,
    overlaps: [],
    lines: change.writer === by ? [] : [`${change.writer} is told what it says now`]
  }
  const { header } = (yield* (yield* Records).get("change", name)).value
  const body = askedOf(header)
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      if (change.writer !== by) yield* tx.send({ kind: "change.amended", from: by, to: change.writer, subject: name, change: name, body })
      yield* keepAnswer(tx, call, output)
    }))
  return output
})
