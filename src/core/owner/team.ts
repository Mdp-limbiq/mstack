import { Effect, Option } from "effect"
import { idOfPending, stateOf } from "../pending/now.ts"
import { Records } from "../services/records.ts"
import { Address, parseAddress, roleOf } from "../schema/address.ts"
import { dutyId } from "../schema/duties.ts"
import type { Time, Uuid } from "../schema/ids.ts"
import { readMessageBody } from "../schema/message-text.ts"
import type { OutboxRow } from "../schema/tables/index.ts"
import { Duties } from "../services/duties.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Store } from "../services/store.ts"
import { itemOf, markOf } from "./marks.ts"
import type { MarkKind } from "./marks.ts"
import { waitingDuties } from "./waits.ts"
import type { WaitingDuty } from "./waits.ts"

// What the team could not do, or answered: the messages for the controller that no record has. They are read where they
// are written, and not where the bus leaves them, so the event of each one and what it says are there at the same time.

const controller = Address.make("controller")

/** Each kind of message, with the kind of its mark. */
export const teamKinds = { "duty.escalated": "duty", reply: "reply", question: "question", happened: "happened", pending: "pending" } as const satisfies Record<string, MarkKind>
type TeamKind = keyof typeof teamKinds
export const teamKindNames = Object.keys(teamKinds) as ReadonlyArray<TeamKind>
export const isTeamKind = (kind: string): kind is TeamKind => Object.hasOwn(teamKinds, kind)

export const teamMark = ({ body_sha256, kind, message }: OutboxRow) => markOf(teamKinds[kind as TeamKind], message, body_sha256)

export interface TeamMessage {
  readonly row: OutboxRow
  readonly seq: number
  readonly since: Time
  readonly isShown: boolean
}

/** The state of a duty may say that it passed up when it was done meanwhile. The facts say it, when they can be asked. */
const holds = Effect.fnUntraced(function*(duty: WaitingDuty) {
  const duties = Option.getOrUndefined(yield* Effect.serviceOption(Duties))
  return duties === undefined || (yield* duties.holds({ id: dutyId(duty), revision: duty.revision }))
})

/**
 * Of each duty that waits for the controller, the last message that says it. `send --reply-to` finds the duty by the
 * subject of the message in the same way.
 */
const passedUp = Effect.fnUntraced(function*(messages: ReadonlyArray<TeamMessage>) {
  const duties = yield* Effect.filter((yield* waitingDuties).filter(({ passed_to }) => passed_to === controller), holds)
  const left = messages.filter(({ row }) => row.kind === "duty.escalated").sort((a, b) => b.seq - a.seq)
  return duties.flatMap((duty) => {
    const at = left.findIndex(({ row: { subject } }) => subject === dutyId(duty) || subject === duty.subject)
    return at === -1 ? [] : left.splice(at, 1)
  })
})

/** What is still open of it, the oldest first. */
export const teamMessages = Effect.gen(function*() {
  const store = yield* Store
  const rows = yield* store.rows("outbox", { address: controller, kind: { in: teamKindNames } })
  if (rows.length === 0) return []
  const events = yield* store.rows("event", { kind: { in: teamKindNames } }, { order: ["seq"] })
  const said = new Map(events.map((event) => [(event.data as { readonly message?: string }).message, event]))
  const all = (yield* Effect.forEach(rows, (row) =>
    Effect.gen(function*() {
      const event = said.get(row.message)
      if (event === undefined) return []
      const item = itemOf(teamKinds[row.kind as TeamKind], row.message)
      const shown = yield* store.row("shown", { item, text_hash: row.body_sha256 })
      return [{ row, seq: event.seq, since: event.at, isShown: shown !== undefined } satisfies TeamMessage]
    }))).flat()
  const unread = all.filter(({ isShown, row }) => (row.kind === "reply" || row.kind === "happened") && !isShown)
  const questions = yield* Effect.filter(all.filter(({ row }) => row.kind === "question"), ({ row }) =>
    Effect.map(store.row("outbox", { reply_to: row.message, from_address: controller }), (answer) => answer === undefined))
  const pending = yield* Effect.filter(all.filter(({ row }) => row.kind === "pending" && row.wakes === "yes"), Effect.fnUntraced(function*({ row }) {
    const found = yield* (yield* Records).find("pending", idOfPending(row.subject))
    return found !== undefined && (yield* stateOf(found.value.header)) === "open"
  }))
  return [...yield* passedUp(all), ...unread, ...questions, ...pending].sort((a, b) => a.seq - b.seq)
})

const bodyOf = Effect.fnUntraced(function*<K extends TeamKind>(kind: K, { body_path, body_sha256 }: OutboxRow) {
  const text = yield* (yield* Store).readText({ path: body_path, sha256: body_sha256 })
  return yield* Effect.fromResult(readMessageBody(kind, text))
})

/** What was asked, when this is the answer. */
const askedIn = Effect.fnUntraced(function*(id: Uuid | null) {
  const row = id === null ? undefined : yield* (yield* Store).row("outbox", { message: id })
  return row?.kind !== "question" ? undefined : (yield* bodyOf("question", row)).text
})

export const teamItems = Effect.gen(function*() {
  const messages = yield* teamMessages
  if (messages.length === 0) return []
  const owner = yield* OwnerText
  const [text, { roles }] = [yield* owner.group("inbox"), yield* owner.group("progress")]
  const role = (address: string) => (Option.isSome(Option.liftThrowable(parseAddress)(address as Address)) ? roles[roleOf(address as Address)] : address)

  return yield* Effect.forEach(messages, ({ row, since }) =>
    Effect.gen(function*() {
      const mark = teamMark(row)
      const item = { mark, class: "team" as const, since }
      const answer = (to: string) => `mstack send ${to} --reply-to ${row.message}`
      if (row.kind === "duty.escalated") {
        const { again, attempts, by, owed } = yield* bodyOf(row.kind, row)
        return { ...item, text: text.passedUp({ owed, by: role(by), attempts }), next: again }
      }
      if (row.kind === "pending") {
        const { text, pending } = yield* bodyOf(row.kind, row)
        return { ...item, text, next: `mstack pending done ${pending}` }
      }
      if (row.kind === "question") {
        return { ...item, text: text.question({ text: (yield* bodyOf(row.kind, row)).text }), next: answer(row.from_address) }
      }
      const said = row.kind === "happened" ? (yield* bodyOf(row.kind, row)).line
        : text.reply({ asked: yield* askedIn(row.reply_to), text: (yield* bodyOf("reply", row)).text })
      return { ...item, text: said, next: `mstack inbox --shown ${mark}` }
    }))
})
