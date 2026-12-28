import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import { Uuid } from "../../core/schema/ids.ts"
import type { InboxRow } from "../../core/schema/tables/index.ts"
import { Sessions } from "../../core/services/host.ts"
import type { ToSay } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"

// What a session reads of the messages that wait for it. One that it was given in a turn that was cut never comes to it as
// a new one, and dsh says how far it got: 04-bus.md, "At least once, and handled once".

export const newId = () => Uuid.make(randomUUID())

const wasCut = "This is not new: it was given before, in a turn that was cut. Look at what was done, and go on from there."

const textOf = Effect.fnUntraced(function*(row: InboxRow) {
  const body = yield* (yield* Store).readText({ path: row.body_path, sha256: row.body_sha256 })
  const head = `${row.kind} from ${row.from_address}, about ${row.subject}, id ${row.message}:`
  return [head, ...row.attempts > 0 ? [wasCut] : [], body.trim()].join("\n\n")
})

const sameAsAbove = (rows: ReadonlyArray<InboxRow>) =>
  "The turn where you read this was cut. These are the same messages that you have above, and not new ones. " +
  `Look at what you did, and go on from there:\n\n${rows.map(({ kind, message, subject }) => `- ${kind} about ${subject}, id ${message}`).join("\n")}`

/** Asked when the session is open: until then nobody knows what dsh saved of it. */
export const wordsFor = Effect.fnUntraced(function*(session: Uuid, rows: ReadonlyArray<InboxRow>) {
  const found = yield* (yield* Sessions).find(session, rows.map(({ message }) => message))
  const heard = rows.filter(({ message }) => found.get(message) === "heard")
  // The text of one that dsh has is the one that it has
  const whole = yield* Effect.forEach(rows.filter((row) => !heard.includes(row)), (row) =>
    Effect.map(textOf(row), (text): ToSay => ({ id: row.message, text })))
  return [...heard.length === 0 ? [] : [{ id: newId(), text: sameAsAbove(heard) }], ...whole]
})
