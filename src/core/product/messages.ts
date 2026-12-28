import { Effect } from "effect"
import { Address } from "../schema/address.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import type { DutyFacts } from "../schema/duties.ts"
import { DatedId } from "../schema/ids.ts"
import type { ItemId, Uuid } from "../schema/ids.ts"
import type { MessageKind } from "../schema/messages.ts"
import { asked } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import type { NewMessageOf } from "../services/store.ts"
import { forMessage } from "../owner/check-text.ts"
import { fit } from "../stages/say/fit.ts"
import { productOf } from "./now.ts"
import type { Ask } from "./now.ts"

// The messages of what is asked of the product role. The program that writes the record sends them, and so does the
// supervisor when they were lost: each one has the same id both times, so it is written once.

export const factsOf = ({ value: { header } }: Ask): DutyFacts<"product"> => ({ for: header.for, rev: header.rev })

/** Of the first time that the duty says it. */
const idOf = (ask: Ask): Uuid =>
  dutyMessageId({
    duty: dutyId({ kind: "product", subject: ask.id, address: productOf(ask.id) }),
    revision: dutyRevision("product", factsOf(ask)),
    given: 0,
    attempt: 0
  })

/** With as much of a text as the board takes, and the name of the record that has it whole. */
const fitting = <K extends MessageKind>(message: NewMessageOf<K>, path: string): NewMessageOf<K> => fit(message, { all: `${path}, that \`record get\` prints` })

/** Recovery reads the same wake from the ask that the program wrote. */
export const wakesProduct = (ask: Ask): NewMessageOf<"product.asked"> | NewMessageOf<"product.replied"> => {
  const { asked_by, for: its, milestone, requests, replies, rev } = ask.value.header
  const wake = { to: productOf(ask.id), subject: ask.id, id: idOf(ask) }
  const reply = replies?.at(-1)
  if (reply?.rev === rev) {
    return fitting({
      ...wake,
      kind: "product.replied",
      from: Address.make("controller"),
      body: { words: forMessage(reply.words, ask.path) }
    }, ask.path)
  }
  const request = requests.at(-1)
  return fitting({
    ...wake,
    kind: "product.asked",
    from: asked_by,
    body: {
      for: its,
      what: forMessage(under(ask.value, asked), ask.path),
      ...(request === undefined ? {} : { request }),
      ...(milestone === null ? {} : { milestone })
    }
  }, ask.path)
}

/** A question is of who asked it. A trial is told to the owner, as a sheet is. */
export const answersTo = ({ asked_by, for: its }: Ask["value"]["header"]): Address => its === "trial" ? Address.make("controller") : asked_by

/** The answer to a question or a trial. */
export const answeredMessage = (ask: Ask, answer: string): NewMessageOf<"product.answered"> =>
  fitting({
    kind: "product.answered",
    from: productOf(ask.id),
    to: answersTo(ask.value.header),
    subject: ask.id,
    body: { answer: forMessage(answer.trim(), ask.path) }
  }, ask.path)

/** A sheet that is ready for the owner. Whoever shows it reads it from its record. */
export const sheetMessage = (ask: Ask): NewMessageOf<"product.answered"> => ({
  kind: "product.answered",
  from: productOf(ask.id),
  to: Address.make("controller"),
  subject: ask.id,
  body: { ask: DatedId.make(ask.id) }
})

/** The items that wait for what was asked: `product/<id>` is what they have in `blocked_by`. */
export const itemsBlockedBy = Effect.fnUntraced(function*(ask: string) {
  const items = yield* (yield* Records).list("backlog")
  return items.flatMap(({ value: { header } }) => header.state === "blocked" && header.blocked_by === productOf(ask) ? [header.id] : [])
})

export interface Ended {
  readonly ask: Ask
  readonly outcome: "closed" | "dropped"
  /** What the owner said when they closed it. */
  readonly words?: string
  /** The items that wait for it. */
  readonly items: ReadonlyArray<ItemId>
}

/** That a sheet or a trial is over, for the general CTO. */
export const closedMessage = (subject: string, { ask, items, outcome, words }: Ended): NewMessageOf<"product.closed"> =>
  fitting({
    kind: "product.closed",
    from: Address.make("controller"),
    to: Address.make("general-cto"),
    subject,
    body: { outcome, words: words === undefined ? null : forMessage(words, ask.path), ask: DatedId.make(ask.id), items: [...items] }
  }, ask.path)

/** One for each request that it is for, so that each one goes on by itself, or one with the milestone of a trial. When there is none, or it was dropped, one with the ask. */
export const closedMessages = (ended: Ended): ReadonlyArray<NewMessageOf<"product.closed">> => {
  const { id, value: { header: { milestone, requests } } } = ended.ask
  const subjects: ReadonlyArray<string> = milestone === null ? requests : [milestone]
  return (ended.outcome === "dropped" || subjects.length === 0 ? [id] : subjects).map((subject) => closedMessage(subject, ended))
}

/** What was said when the owner closed it, from its record: for whoever lost the message. */
export const closedAsk = Effect.fnUntraced(function*(id: string) {
  const ask = yield* (yield* Records).get("product-ask", id)
  const words = ask.value.header.closed?.words
  return { ask, outcome: "closed", items: yield* itemsBlockedBy(id), ...(words === undefined ? {} : { words }) } satisfies Ended as Ended
})

/** For the session that may be working on it. It stops the turn. */
export const droppedMessage = (ask: Ask, says: string): NewMessageOf<"product.replied"> => ({
  kind: "product.replied",
  from: Address.make("controller"),
  to: productOf(ask.id),
  subject: ask.id,
  body: { dropped: says }
})
