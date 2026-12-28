import { Effect } from "effect"
import type { InboxRow, OutboxRow } from "../core/schema/tables/index.ts"
import type { ProjectWrites } from "../core/services/store.ts"

const deliverTo = Effect.fnUntraced(function*(tx: ProjectWrites, row: OutboxRow, address: InboxRow["address"], wakes: InboxRow["wakes"]) {
  if ((yield* tx.row("inbox", { message: row.message, address })) !== undefined) return
  yield* tx.insert("inbox", {
    message: row.message,
    address,
    kind: row.kind,
    subject: row.subject,
    from_address: row.from_address,
    reply_to: row.reply_to,
    wakes,
    state: "waiting",
    given_to: null,
    attempts: 0,
    body_path: row.body_path,
    body_sha256: row.body_sha256,
    at: tx.at
  })
})

/** To who gets it and to who gets a copy, once each however many times it is asked for. */
export const deliverRow = Effect.fnUntraced(function*(tx: ProjectWrites, row: OutboxRow) {
  yield* deliverTo(tx, row, row.address, row.wakes)
  // A copy never wakes
  if (row.copy_to !== null) yield* deliverTo(tx, row, row.copy_to, "no")
})
