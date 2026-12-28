import { Effect } from "effect"
import { parseAddress } from "../schema/address.ts"
import type { Address, Sender } from "../schema/address.ts"
import { endedStages } from "../schema/stages.ts"
import type { Uuid } from "../schema/ids.ts"
import { duty } from "../services/duties.ts"
import { Store } from "../services/store.ts"
import { sinceSaid } from "./read/since.ts"

export default duty({
  kind: "answer",
  /** One about a change that ended has nobody that waits for it, or nobody that can answer it. */
  owes: Effect.gen(function*() {
    const store = yield* Store
    const answered = new Set((yield* store.rows("outbox", { kind: "reply" })).map(({ reply_to }) => reply_to))
    const open = (yield* store.rows("outbox", { kind: "question" })).filter(({ message }) => !answered.has(message))
    if (open.length === 0) return []
    const ended = new Set((yield* store.rows("change", { state: { in: endedStages } })).map(({ name }) => name))
    const isOver = (one: Sender) => {
      const parts = one === "supervisor" ? undefined : parseAddress(one)
      return parts !== undefined && "change" in parts && ended.has(parts.change)
    }
    const dropped = new Set((yield* store.rows("inbox", { kind: "question", state: "dropped" })).map(({ message }) => message))
    const events = yield* store.rows("event", { kind: "question" })
    const times = new Map(events.map(({ at, data }) => [(data as { readonly message: Uuid }).message, at]))
    const now = yield* sinceSaid([])
    return open.filter(({ address, from_address, message }) => !isOver(address) && !isOver(from_address) && !dropped.has(message))
      .map(({ address, message }) => ({
        address: address as Address,
        subject: message,
        since: times.get(message) ?? now,
        facts: { question: message }
      }))
  }),
  says: ({ facts: { question } }) => `an answer to the question ${question}: \`send\` it to who asked, with \`--reply-to ${question}\``
})
