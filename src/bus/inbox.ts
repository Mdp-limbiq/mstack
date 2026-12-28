import { Effect } from "effect"
import { parseAddress } from "../core/schema/address.ts"
import { sha256 } from "../core/schema/hash.ts"
import type { Uuid } from "../core/schema/ids.ts"
import type { BusCursorRow, InboxRow, OutboxRow } from "../core/schema/tables/index.ts"
import type { ProjectStore, ProjectWrites } from "../core/services/store.ts"
import { isOpen } from "../core/addresses.ts"
import { deliverRow } from "./deliver.ts"
import { flag, keepFlagText } from "./outbox.ts"
import { hasLabels, ownKinds, postOf, postOfRow } from "./wire.ts"
import type { FeedEvent, FeedPage, Message } from "./wire.ts"
import { asOnBoard, fromBoard } from "./words.ts"

// From the board to `inbox`. What is delivered is the row that a program of mstack wrote, and never what the board says:
// whoever finds its token can post in anybody's name.

type Arrived =
  | { readonly _tag: "Skipped" }
  | { readonly _tag: "Ours"; readonly row: OutboxRow }
  | { readonly _tag: "Strange"; readonly subject: string; readonly text: { readonly path: string; readonly sha256: OutboxRow["body_sha256"] } }

/** The text of the board is the one that was sent, as it was or as the board needs it. */
const hasTextOf = (store: ProjectStore, message: Message, row: Pick<OutboxRow, "body_sha256" | "body_path">) =>
  sha256(fromBoard(message.text)) === row.body_sha256
    ? Effect.succeed(true)
    : store.readText({ path: row.body_path, sha256: row.body_sha256 }).pipe(
      Effect.map((text) => asOnBoard(text) === message.text),
      Effect.catchTag("FileFailed", () => Effect.succeed(false))
    )

const one = Effect.fnUntraced(function*(store: ProjectStore, message: Message, rows: ReadonlyMap<string, OutboxRow>) {
  const post = postOf(message)
  const row = post === undefined ? undefined : rows.get(post.id)
  // Its labels do not need the text of the row
  if (row !== undefined && hasLabels(message, postOfRow(row, "")) && (yield* hasTextOf(store, message, row))) {
    return { _tag: "Ours", row } satisfies Arrived as Arrived
  }
  // An older or newer program may have posted it before this one took over the cursor.
  if (post === undefined && message.labels["id"] !== undefined) {
    const skipped = yield* store.skippedPost(message.labels["id"])
    if (skipped !== undefined && skipped.channel === message.channel &&
      hasLabels(message, postOfRow(skipped, "")) && (yield* hasTextOf(store, message, skipped))) {
      return { _tag: "Skipped" } satisfies Arrived as Arrived
    }
  }
  const says = row === undefined
    ? "no program of mstack wrote it"
    : `it has the id ${row.message}, and it is not what mstack wrote with that id`
  const text = yield* keepFlagText(
    store,
    `A message arrived on the bus that was not delivered: ${says}. It is number ${message.id}, in the channel \`${message.channel}\`. Somebody found the token of the bus and used it.`
  )
  return { _tag: "Strange", subject: post?.labels.subject ?? "bus", text } satisfies Arrived as Arrived
})

/** What is in the feed and is not between roles. A label that says so is not enough: anybody can write it. */
const isOwn = ({ isTask, message }: FeedEvent, generation: string) =>
  isTask || message?.labels["kind"] === ownKinds.generation && message.text === generation

/** Why nobody is at the address of a change any more. */
const endOf = Effect.fnUntraced(function*(tx: ProjectWrites, address: InboxRow["address"]) {
  const parts = parseAddress(address)
  if (parts.role !== "writer" && parts.role !== "reviewer") return undefined
  const change = yield* tx.row("change", { name: parts.change })
  if (change === undefined || isOpen(change)) return undefined
  // Its row says it before its record is closed. If that cannot be done, the change is open again
  const isEnding = (yield* tx.row("intent", { kind: "abandon", subject: change.name, done_at: null })) !== undefined
  return isEnding ? undefined : `the change \`${change.name}\` is ${change.state}`
})

/** What waits for a change that ended is not given, less what says that it ended. */
const dropEnded = Effect.fnUntraced(function*(tx: ProjectWrites) {
  for (const { address, kind, message, subject } of yield* tx.rows("inbox", { state: "waiting", kind: { not: "change.abandoned" } })) {
    const reason = yield* endOf(tx, address)
    if (reason === undefined) continue
    yield* tx.update("inbox", { message, address }, { state: "dropped" })
    yield* tx.event({ actor: "supervise", kind: "message.dropped", subject, data: { message, address, reason } })
  }
})

/**
 * Writes what a page of the feed has, and the cursor, in one transaction. Gives the cursor as it is after it. When the
 * cursor is not the one that the page was asked with, somebody moved it, and nothing is written.
 */
export const arrive = Effect.fnUntraced(function*(store: ProjectStore, page: FeedPage, from: BusCursorRow) {
  if (page.end === from.position) return from
  const messages = page.events.flatMap((event) => event.message === undefined || isOwn(event, from.generation) ? [] : [event.message])
  const ids = messages.flatMap((message) => postOf(message)?.id ?? [])
  const known = ids.length === 0 ? [] : yield* store.rows("outbox", { message: { in: ids as ReadonlyArray<Uuid> } })
  const rows = new Map(known.map((row) => [row.message as string, row]))
  const arrived = yield* Effect.forEach(messages, (message) => one(store, message, rows))
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const now = yield* tx.row("bus_cursor", {})
      if (now === undefined || now.generation !== from.generation || now.position !== from.position) return now
      // A program may have written its row after they were looked for: the page is read again, and it is no stranger
      const missing = ids.filter((id) => !rows.has(id))
      if (missing.length > 0 && (yield* tx.rows("outbox", { message: { in: missing as ReadonlyArray<Uuid> } })).length > 0) return now
      yield* tx.update("bus_cursor", { generation: from.generation }, { position: page.end })
      for (const each of arrived) {
        if (each._tag === "Skipped") continue
        if (each._tag === "Strange") {
          yield* flag(tx, each.subject, each.text)
          continue
        }
        yield* deliverRow(tx, each.row)
      }
      yield* dropEnded(tx)
      return { ...from, position: page.end }
    })
  )
})
