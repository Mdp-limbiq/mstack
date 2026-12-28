import { Effect, Schema } from "effect"
import { hasRoom, itemsNow } from "../duties/items/ready.ts"
import { BatchId, ChangeName } from "../schema/ids.ts"
import type { FlagRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"

// Some flags say something that can be looked at again. One that is settled while it is still so is never raised again,
// because the same facts are the same flag, and then nobody knows.

// A subject is of any kind, and the store reads an id only when it has its form
const isChange = Schema.is(ChangeName)
const isBatch = Schema.is(BatchId)

/** Open for the records and not for the store, or the other way. */
const halfOpen = Effect.fnUntraced(function*(subject: string) {
  if (!isChange(subject)) return undefined
  const inRecords = (yield* (yield* Records).list("change")).some(({ id, value }) => id === subject && value.header.outcome === "open")
  const row = yield* (yield* Store).row("change", { name: subject })
  const inStore = row !== undefined && (row.state === "open" || row.state === "opening")
  return inRecords === inStore ? undefined : `${subject} is open ${inRecords ? "in the records and not in the store" : "in the store and not in the records"}`
})

/** The supervisor opens it by itself as soon as it can, so one that it does not open has something wrong. */
const doesNotOpen = Effect.fnUntraced(function*(subject: string) {
  const { ready } = yield* itemsNow
  const isReady = ready.some(({ item, needs }) => (item.id as string) === subject && needs === undefined)
  return isReady && (yield* hasRoom) ? `${subject} is prepared and ready, and it did not open` : undefined
})

const stillPublishing = Effect.fnUntraced(function*(subject: string) {
  const batch = isBatch(subject) ? yield* (yield* Store).row("batch", { id: subject, state: "publishing" }) : undefined
  return batch === undefined ? undefined : `the batch ${subject} is still going into the base`
})

/** One that is newer than the flag is of a program that works now. */
const cutHalfway = Effect.fnUntraced(function*(subject: string, at: FlagRow["at"]) {
  const intent = yield* (yield* Store).row("intent", { subject, done_at: null, at: { before: at } })
  return intent === undefined ? undefined : `what was cut on ${intent.at} (${intent.kind}) is still halfway`
})

/** What is still so, or undefined when it is not or no program can tell. */
export const stillTrue = Effect.fnUntraced(function*({ at, subject }: Pick<FlagRow, "at" | "subject">) {
  return (yield* halfOpen(subject)) ?? (yield* doesNotOpen(subject)) ?? (yield* stillPublishing(subject)) ?? (yield* cutHalfway(subject, at))
})
