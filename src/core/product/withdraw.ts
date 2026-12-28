import { Effect } from "effect"
import type { NewPlan } from "../owner/intents.ts"
import { asked } from "../schema/records/product-ask.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { closedMessages, droppedMessage, itemsBlockedBy, wakesProduct } from "./messages.ts"
import { askRecord, askWith } from "./now.ts"
import type { Ask } from "./now.ts"
import { openSheetOf } from "./route.ts"

// What happens to the sheet when the owner withdraws a request that is in it.
// It goes in the same commit as the request.

type Kept = KeptRecord<"product">

/** Stop the session and release anything that was waiting for this ask. */
const drop = Effect.fnUntraced(function*(ask: Ask, request: string, sheet: Kept | undefined) {
  const next = askWith(ask, { state: "dropped", requests: [] })
  const closedAgain: ReadonlyArray<NewRecord> = sheet === undefined || sheet.value.header.closed === null || sheet.value.header.state === "closed"
    ? []
    : [{ kind: "product", id: "", rev: sheet.value.header.rev, value: { ...sheet.value, header: { ...sheet.value.header, state: "closed" } } }]
  return {
    records: [askRecord(next), ...closedAgain],
    message: [
      ...closedMessages({ ask: next, outcome: "dropped", items: yield* itemsBlockedBy(ask.id) }),
      droppedMessage(next, `The owner withdrew the request \`${request}\`, that was the only one of \`${ask.id}\`. Nobody waits for the sheet now.`)
    ]
  } satisfies Pick<NewPlan, "message"> & { readonly records: ReadonlyArray<NewRecord> }
})

/** Undefined: no sheet that is being talked over has it. */
export const withdrawFromSheet = Effect.fnUntraced(function*(request: KeptRecord<"request">) {
  const records = yield* Records
  const ask = openSheetOf(request.id, yield* records.list("product-ask"))
  if (ask === undefined) return undefined
  const sheet = yield* records.find("product")
  const requests = ask.value.header.requests.filter((one) => one !== request.id)
  // Only restore a previous close when the role never replaced its text.
  const untouched = sheet?.value.header.ask !== ask.id && !ask.value.header.replies?.length
  if (requests.length === 0 && (sheet?.value.header.closed == null || untouched)) return yield* drop(ask, request.id, sheet)

  const next = askWith(ask, { state: "asked", requests })
  const sections = next.value.sections.map((one) => one.heading.trim() === asked
    ? { ...one, text: `${one.text}\nThe owner withdrew request \`${request.id}\`.\n` }
    : one)
  const updated = { ...next, value: { ...next.value, sections } }
  return { records: [askRecord(updated)], message: [wakesProduct(updated)] }
})
