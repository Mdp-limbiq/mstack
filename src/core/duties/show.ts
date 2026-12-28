import { Effect } from "effect"
import { decisionHash, doneHash, itemOf, noticeHash } from "../owner/marks.ts"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import type { Sha256 } from "../schema/ids.ts"
import { Unavailable } from "../schema/errors.ts"
import type { MessageKind } from "../schema/messages.ts"
import { duty } from "../services/duties.ts"
import { answeredMessage, sheetMessage } from "../product/messages.ts"
import { toRead } from "../product/now.ts"
import { answered } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { NewMessage } from "../services/store.ts"
import { sinceSaid } from "./read/since.ts"

const controller = Address.make("controller")
const announcedBy = { decision: "decision.asked", notice: "notice", request: "request.done", product: "product.answered" } as const satisfies Record<string, MessageKind>

/** What the owner has to see, with the hash of what it says now. */
const toShow = Effect.gen(function*() {
  const records = yield* Records
  const store = yield* Store
  const asks = yield* Effect.forEach(yield* records.list("product-ask"), (ask) => Effect.map(toRead(ask), (text) => ({ id: ask.id, text })))
  const all = [
    ...asks.flatMap(({ id, text }) => text === undefined ? [] : [{ kind: "product" as const, id, text }]),
    ...(yield* records.list("decision")).filter(({ value }) => value.header.state === "asked").map(({ id, value }) => ({ kind: "decision" as const, id, text: decisionHash(value) })),
    ...(yield* records.list("notice")).filter(({ value }) => value.header.state !== "withdrawn").map(({ id, value }) => ({ kind: "notice" as const, id, text: noticeHash(value) })),
    ...(yield* records.list("request")).filter(({ value }) => value.header.state === "done").map(({ id, value }) => ({ kind: "request" as const, id, text: doneHash(value) }))
  ]
  const shown = new Set((yield* store.rows("shown")).map(({ item, text_hash }) => `${item} ${text_hash}`))
  return all.filter(({ id, kind, text }) => !shown.has(`${itemOf(kind, id)} ${text}`))
})

/**
 * What the team answered, that no record has. The rest of the class `team` is owed already: a question has its `answer`,
 * and a duty that passed up is of the controller until it is done.
 */
const replies = Effect.gen(function*() {
  const store = yield* Store
  const rows = yield* store.rows("outbox", { address: controller, kind: "reply" })
  if (rows.length === 0) return []
  const shown = new Set((yield* store.rows("shown")).map(({ item, text_hash }) => `${item} ${text_hash}`))
  const events = yield* store.rows("event", { kind: "reply" })
  const times = new Map(events.map(({ at, data }) => [(data as { readonly message: string }).message, at]))
  const now = yield* sinceSaid([])
  return rows.filter(({ body_sha256, message }) => !shown.has(`${itemOf("reply", message)} ${body_sha256}`))
    .map(({ body_sha256, message }) => ({ address: controller, subject: message, since: times.get(message) ?? now, facts: { text: body_sha256 } }))
})

const nothing = (id: string) => new Unavailable({ needs: id, says: "it was shown, or it is not there any more" })

/** The one that was lost, whole: the chat of the owner takes no `duty`. */
const messageOf = Effect.fnUntraced(function*(id: string, hash: Sha256): Effect.fn.Return<NewMessage, unknown, Records | Store> {
  const records = yield* Records
  const kind = (yield* toShow).find((one) => one.id === id && one.text === hash)?.kind
  switch (kind) {
    case "decision": {
      const { asked_by } = (yield* records.get("decision", id)).value.header
      const from = asked_by === "not recorded" ? "supervisor" : asked_by
      return { kind: "decision.asked", from, to: controller, subject: id, body: { decision: DatedId.make(id) } }
    }
    case "notice": {
      const { header } = (yield* records.get("notice", id)).value
      return { kind: "notice", from: "supervisor", to: controller, subject: id, body: { notice: DatedId.make(id), kind: header.kind } }
    }
    case "request": {
      const { evidence } = (yield* records.get("request", id)).value.header
      return { kind: "request.done", from: Address.make("general-cto"), to: controller, subject: id, body: { evidence: evidence ?? [] } }
    }
    case "product": {
      const ask = yield* records.get("product-ask", id)
      return ask.value.header.for === "trial" ? answeredMessage(ask, under(ask.value, answered)) : sheetMessage(ask)
    }
    default:
      return yield* nothing(id)
  }
})

export default duty({
  kind: "show",
  owes: Effect.gen(function*() {
    const ofRecords = yield* Effect.forEach(yield* toShow, ({ id, kind, text }) =>
      Effect.map(sinceSaid([announcedBy[kind]], id), (since) => ({ address: controller, subject: id as string, since, facts: { text } })))
    return [...ofRecords, ...yield* replies]
  }),
  says: ({ subject }) => `showing ${subject} to the owner`,
  message: ({ facts: { text }, subject }) => messageOf(subject, text) as never
})
