import { Effect } from "effect"
import { endedTo, findAddress, isNobody } from "../addresses.ts"
import { writeHeld } from "../architectures/write.ts"
import { nowTime } from "../owner/check-text.ts"
import { parseAddress } from "../schema/address.ts"
import { printBody } from "../schema/body.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import { uuidV5 } from "../schema/hash.ts"
import { ChangeName, DatedId, Slug, Uuid } from "../schema/ids.ts"
import type { Time } from "../schema/ids.ts"
import type { Pending } from "../schema/records/pending.ts"
import { endedStages } from "../schema/stages.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord, ValueOf } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { fit } from "../stages/say/fit.ts"

/** A request, an architecture and a pending can all have the same dated id. */
export const subjectOf = (id: string) => `pending/${id}`
export const idOfPending = (subject: string) => DatedId.make(subject.slice("pending/".length))
export const textOf = (value: ValueOf<"pending">) => printBody(value).replace(/\n$/, "")

/** Only these ids, given by the supervisor, belong to the facts of the sweep. */
export const factKey = (id: string, { given_by }: Pending) =>
  given_by === "supervisor" ? /^\d{4}-\d{2}-\d{2}-fact-([a-f0-9]{32})-\d+$/.exec(id)?.[1] : undefined

const ended = (name: ChangeName) =>
  Effect.flatMap(Store, (store) => Effect.map(store.row("change", { name, state: { in: endedStages } }), (row) => row !== undefined))

/** The address of a reviewer can be used again. Its verdict ends the work given to that reading. */
const holderOver = Effect.fnUntraced(function*({ holder, given_at }: Pending) {
  if (isNobody(yield* findAddress(holder))) return true
  const parts = parseAddress(holder)
  if (parts.role !== "reviewer") return false
  const store = yield* Store
  const verdict = yield* store.row("review", {
    subject_kind: "change", subject: Slug.make(parts.change), state: { in: ["passed", "failed"] }
  }, { order: ["-at"] })
  if (verdict === undefined) return false
  if (verdict.at >= given_at) return true
  const last = yield* store.row("submission", { change: parts.change }, { order: ["-number"] })
  return last?.number === verdict.submission
})

/** A subject that ended releases the work without a write or a notice, even when its holder left too. */
const subjectOver = Effect.fnUntraced(function*(about: Pending["about"]) {
  if (about === null) return false
  const [kind, id] = about.split("/")
  if (kind === "change") return yield* ended(ChangeName.make(id!))
  const records = yield* Records
  if (kind === "request") {
    const now = (yield* records.find("request", id))?.value.header.state
    // A request marked done can still be returned by the owner.
    return now === "accepted" || now === "withdrawn"
  }
  const now = (yield* records.find("architecture", id))?.value.header.state
  return now === "decided" || now === "superseded"
})

/** Readers see the end immediately. Only the sweep needs to distinguish its cause. */
const statusOf = Effect.fnUntraced(function*(header: Pending) {
  if (header.state !== "open") return header.state
  if (yield* subjectOver(header.about)) return "ended" as const
  return (yield* holderOver(header)) ? "gone" as const : "open" as const
})

export const stateOf = (header: Pending) => Effect.map(statusOf(header), (state) => state === "gone" ? "ended" as const : state)

/** Open work can still be waiting for its hour. */
export const dueAt = ({ by }: Pending, at: number) => by === null || Date.parse(by) <= at

/** A reminder or wait from before the new hour belongs to the old revision. */
export const stillOwed = Effect.fnUntraced(function*(subject: string, since: Time) {
  const found = yield* (yield* Records).find("pending", idOfPending(subject))
  return found !== undefined && dueAt(found.value.header, Date.parse(since)) && (yield* stateOf(found.value.header)) === "open"
})

const endings = Uuid.make("cf11b219-4bc7-58fb-85e8-107ac362319a")

/** The record remembers the notice through a cut or a rebuild, even when the holder has come back. */
const tellGiver = Effect.fnUntraced(function*({ id, value, path }: KeptRecord<"pending">) {
  const { holder, about, closed, ended_to } = value.header
  if (ended_to === undefined || closed?.by !== "supervisor") return
  const store = yield* Store
  const message = uuidV5(endings, id)
  if (yield* store.row("outbox", { message })) return
  const subject = subjectOf(id)
  const to = yield* endedTo(value.header)
  const facts = { pending: id, holder, about, text: textOf(value) }
  const notice = fit({
    kind: "happened", id: message, from: "supervisor", to, subject, ...channelOfHolder(holder),
    body: { what: "pending.ended", about: subject, facts, line: `${subject} was dropped. ${closed.line}` }
  }, { all: path })
  yield* store.transaction((tx) => tx.send(notice))
})

/** Commit all missing holders together before sending anything. A retry reads the committed drops. */
export const openPendings = Effect.fnUntraced(function*(sweep: boolean, factsFailed: boolean) {
  const records = yield* Records
  const open: KeptRecord<"pending">[] = []
  const closedWork: KeptRecord<"pending">[] = []
  const notices: KeptRecord<"pending">[] = []
  const read = Effect.gen(function*() {
    open.length = closedWork.length = notices.length = 0
    const writes: NewRecord[] = []
    for (const one of yield* records.list("pending")) {
      const { id, value } = one
      const { header } = value
      if (factsFailed && header.state === "open" && factKey(id, header) !== undefined) continue
      const state = yield* statusOf(header)
      if (state === "open") open.push(one)
      else if (header.closed !== null) closedWork.push(one)
      if (!sweep) continue
      if (state === "dropped" && header.ended_to !== undefined) notices.push(one)
      if (state !== "gone") continue
      const closed = { at: yield* nowTime, by: "supervisor" as const, line: `Nobody is at ${header.holder} any more.` }
      const dropped = { ...value, header: { ...header, state: "dropped" as const, closed, ended_to: yield* endedTo(header) } }
      writes.push({ kind: "pending", id, rev: header.rev, value: dropped })
      closedWork.push({ ...one, value: dropped })
      notices.push({ ...one, value: dropped })
    }
    if (writes.length > 0) return { records: writes, by: "supervisor", message: "Drop pending work whose holder has gone" }
  })
  if (!sweep) yield* read
  else {
    yield* writeHeld(read, ["pending", "request", "research", "product-ask", "project", "runbook"])
    for (const one of notices) yield* tellGiver(one)
  }
  return { open, closedWork }
})

/** Use the same channel for the original, a recovered message and the supervisor's reminder. */
export const channelOfHolder = (holder: Pending["holder"]) => {
  const parts = parseAddress(holder)
  return "change" in parts ? { change: parts.change } : {}
}

/** The first wake and the supervisor's replacement have the same id, even if both see the new record at once. */
export const announcement = (id: DatedId, value: ValueOf<"pending">, quiet = false) => {
  const { holder, given_by, about, by, rev } = value.header
  const subject = subjectOf(id)
  const duty = dutyId({ kind: "pending", subject, address: holder })
  const revision = dutyRevision("pending", { rev })
  return {
    kind: "pending" as const,
    from: given_by,
    to: holder,
    ...channelOfHolder(holder),
    subject,
    ...(quiet ? {} : { id: dutyMessageId({ duty, revision, given: 0, attempt: 0 }) }),
    body: { pending: id, text: textOf(value), about, by, ...(quiet ? { quiet } : {}) }
  }
}
