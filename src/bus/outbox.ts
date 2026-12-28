import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { Uuid } from "../core/schema/ids.ts"
import type { OutboxRow } from "../core/schema/tables/index.ts"
import { OtherText } from "../core/services/bus.ts"
import type { ProjectStore, ProjectWrites } from "../core/services/store.ts"
import type { Client, Connection } from "./client.ts"
import { down } from "./client.ts"
import { deliverRow } from "./deliver.ts"
import { postOfRow, put } from "./wire.ts"
import type { Posted } from "./wire.ts"

// From `outbox` to the board.

/** As they were sent, so that a channel reads in order: a row has no hour, and its event has the place. */
const asSent = Effect.fnUntraced(function*(store: ProjectStore, rows: ReadonlyArray<OutboxRow>) {
  if (rows.length < 2) return rows
  const events = yield* store.rows("event", { kind: { in: [...new Set(rows.map(({ kind }) => kind))] } })
  const places = new Map(events.map(({ data, seq }) => [(data as { readonly message?: string }).message, seq]))
  const placeOf = ({ message }: OutboxRow) => places.get(message) ?? Number.MAX_SAFE_INTEGER
  return [...rows].sort((a, b) => placeOf(a) - placeOf(b))
})

/** A thing that a role has to look at. */
export const flag = (tx: ProjectWrites, subject: string, text: { readonly path: string; readonly sha256: OutboxRow["body_sha256"] }) =>
  tx.insert("flag", {
    id: Uuid.make(randomUUID()),
    subject,
    text_path: text.path,
    text_sha256: text.sha256,
    state: "open",
    settled_by: null,
    at: tx.at
  })

export const keepFlagText = (store: ProjectStore, says: string) =>
  store.keepText(says).pipe(Effect.mapError((error) => down(error.message)))

/** Trying again does not repair it, and it must not stop the ones that come after: it is taken out, and a role is told. */
const giveUp = Effect.fnUntraced(function*(store: ProjectStore, row: OutboxRow, bus_id: string, reason: string) {
  const text = yield* keepFlagText(
    store,
    `The \`${row.kind}\` from ${row.from_address} to ${row.address} did not travel, and it is not tried again: ${reason}. Its id is ${row.message}, and its text is in ${row.body_path}.`
  )
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.update("outbox", { message: row.message }, { bus_id, posted_at: tx.at })
      yield* tx.event({
        actor: "supervise",
        kind: "message.dropped",
        subject: row.subject,
        data: { message: row.message, address: row.address, reason }
      })
      yield* flag(tx, row.subject, text)
    })
  )
})

const post = Effect.fnUntraced(function*(store: ProjectStore, client: Client, connection: Connection, row: OutboxRow) {
  const text = yield* store.readText({ path: row.body_path, sha256: row.body_sha256 }).pipe(
    Effect.catchTag("FileFailed", (error) =>
      error.reason === "NotFound" ? Effect.succeed(undefined) : Effect.fail(down(error.message)))
  )
  return text === undefined
    ? { _tag: "Refused", says: "the file with its text is not there" } satisfies Posted as Posted
    : yield* put(client, connection, postOfRow(row, text))
})

/**
 * Posts these rows in the order in which they were sent, and gives how many. It stops when the board does not answer, and
 * goes on after one that the board has with another text or does not take. The first of those is the error at the end.
 * A new log is read from its beginning after this, and the cursor that there is is of another one.
 */
export const postRows = Effect.fnUntraced(function*(
  store: ProjectStore,
  client: Client,
  connection: Connection,
  rows: ReadonlyArray<OutboxRow>,
  { isNewLog = false }: { readonly isNewLog?: boolean } = {}
) {
  let posted = 0
  let fault: OtherText | undefined
  for (const row of yield* asSent(store, rows)) {
    const done = yield* post(store, client, connection, row)
    if (done._tag === "Posted") {
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.update("outbox", { message: row.message }, { bus_id: done.bus_id, posted_at: tx.at })
          // The board had it from before, as when the store was lost and the same event is told again. It was read when
          // nobody knew its row, and it is not read a second time
          const cursor = isNewLog ? undefined : yield* tx.row("bus_cursor", {})
          if (cursor !== undefined && Number(done.bus_id) <= cursor.position) yield* deliverRow(tx, row)
        })
      )
      posted += 1
    } else if (done._tag === "Refused") {
      yield* giveUp(store, row, "refused", done.says)
    } else {
      yield* giveUp(store, row, done.bus_id, "the bus has something else with its id")
      fault ??= new OtherText({ id: row.message })
    }
  }
  return fault === undefined ? posted : yield* fault
})

/** The ones that `giveUp` took out. */
export const givenUp = (store: ProjectStore) =>
  Effect.map(store.rows("event", { kind: "message.dropped" }), (events) =>
    new Set(events.map(({ data }) => (data as { readonly message?: string }).message)))
