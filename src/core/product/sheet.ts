import { Effect } from "effect"
import { alreadySo, carryOut, toDo } from "../owner/intents.ts"
import type { Call } from "../program/contract.ts"
import { parseBody, printBody } from "../schema/body.ts"
import type { DatedId } from "../schema/ids.ts"
import { productRecord, splitHeader } from "../schema/records/index.ts"
import { Records } from "../services/records.ts"
import type { RoleCaller } from "../stages/work/caller.ts"
import { holdNoKey, refuse } from "../stages/work/refuse.ts"
import { sheetMessage } from "./messages.ts"
import { askOver, askRecord, askWith } from "./now.ts"

/** Commit the free text and the end of the duty together, once. */
export const answerSheet = Effect.fnUntraced(function*(id: DatedId, text: string, { address }: RoleCaller, call: Call) {
  yield* holdNoKey(text)
  const body = parseBody(text)
  const records = yield* Records
  const judge = Effect.gen(function*() {
    // A concurrent reply moves the ask. Recheck its state before writing either record.
    const ask = yield* records.get("product-ask", id)
    const sheet = yield* records.find("product")
    const { state } = ask.value.header
    if (state === "answered") {
      if (sheet?.value.header.ask === id && printBody(sheet.value) === printBody(body)) return alreadySo
      return yield* refuse("already-answered", `\`${id}\` was answered, with another sheet`, "End your turn: the owner has the turn")
    }
    if (state !== "asked") return yield* askOver(ask)
    const was = sheet?.value.header
    const header = { ...splitHeader(productRecord, was).more, format: "2.0", rev: 1, state: "draft", ask: id, closed: was?.closed ?? null } as const
    return toDo({
      by: address,
      says: `Answer ${id} with the sheet`,
      records: [
        askRecord(askWith(ask, { state: "answered" })),
        { kind: "product", id: "", rev: was?.rev ?? 0, value: { header, ...body } }
      ],
      message: sheetMessage(ask)
    })
  })
  const answer = { id, state: "answered" as const, to: "controller" }
  return yield* carryOut(call, { kind: "product", subject: id }, judge, Effect.succeed(answer))
})
