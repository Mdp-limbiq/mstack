import { Effect } from "effect"
import { bringEvents, eventsOfGoal } from "../infrastructure/state.ts"
import { asWritten, nowTime, refuse } from "../owner/check-text.ts"
import { alreadySo, carryOut, toDo } from "../owner/intents.ts"
import { itemOf, sheetHash, sheetText, shortHash } from "../owner/marks.ts"
import type { Call } from "../program/contract.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { closedMessages, itemsBlockedBy } from "./messages.ts"
import { askRecord, askWith } from "./now.ts"
import { findTalk, holdOwner, talkOver } from "./talk.ts"
import type { OwnerSaid } from "./talk.ts"

export interface Closing extends OwnerSaid {
  /** Of a sheet: the hash of what the owner read. */
  readonly text?: string | undefined
}

/** Only the owner's words close a sheet, and only the text that they read. Of a trial any words are the answer. `answer`: what the program says. */
export const closeProduct = Effect.fnUntraced(function*<A, E, R>(given: Closing, call: Call, answer: Effect.Effect<A, E, R>) {
  const by = yield* holdOwner(call)
  const words = asWritten(given.words)
  const { id, text } = given
  const records = yield* Records
  const store = yield* Store

  const judge = Effect.gen(function*() {
    const ask = yield* findTalk({ ...given, words })
    const { closed, for: what, state } = ask.value.header
    if (state === "closed" && closed?.words === words) return alreadySo
    if (state === "closed" || state === "dropped") return yield* talkOver(ask)
    const decision = { by, at: yield* nowTime, words }
    const closing = {
      by,
      says: `Close the ${what} ${id}`,
      message: closedMessages({ ask, outcome: "closed", words, items: yield* itemsBlockedBy(id) }),
      closes: id
    }
    if (what === "trial") return toDo({ ...closing, records: [askRecord(askWith(ask, { state: "closed", closed: decision }))] })
    const sheet = yield* records.find("product")
    const text_hash = sheet && sheetHash(sheet.value)
    if (sheet?.value.header.ask !== id || text_hash === undefined || text !== shortHash(text_hash)) {
      return yield* refuse("text-changed", "The sheet is not the one of that hash", "Show the owner what `mstack inbox` prints of it now, and close it with that hash")
    }
    if ((yield* store.row("shown", { item: itemOf("product", id), text_hash })) === undefined) {
      return yield* refuse(
        "never-shown",
        `The owner did not see the sheet of \`${id}\` as it is now`,
        "Show it whole, and mark it with `mstack inbox --shown <mark>`. Then the owner closes it, or says what is missing"
      )
    }
    const next = askWith(ask, { state: "closed", closed: { ...decision, text: sheetText(sheet.value) } })
    return toDo({
      ...closing,
      records: [
        askRecord(next),
        {
          kind: "product",
          id: "",
          rev: sheet.value.header.rev,
          value: { ...sheet.value, header: { ...sheet.value.header, state: "closed", closed: decision } }
        }
      ]
    })
  })
  const said = yield* carryOut(call, { kind: "product", subject: id }, judge, answer)
  // The target was built on the path that the sheet has
  yield* Effect.flatMap(eventsOfGoal, bringEvents)
  return said
})
