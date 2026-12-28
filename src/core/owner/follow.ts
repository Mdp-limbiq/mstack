import { Effect, Schedule, Stream } from "effect"
import type { InboxSignal } from "../program/contracts/inbox.ts"
import { version } from "../program/version.ts"
import type { Sha256 } from "../schema/ids.ts"
import type { EventRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { toRead } from "../product/now.ts"
import { nowTime } from "./check-text.ts"
import { decisionHash, doneHash, itemOf, markOf, noticeHash } from "./marks.ts"
import type { MarkKind } from "./marks.ts"
import { teamKindNames, teamMark, teamMessages } from "./team.ts"

// `mstack inbox --follow`: what arrives for the controller, for the notifier of this computer or of another one. It only
// looks: it takes nothing and marks nothing.

type Signal = typeof InboxSignal.Type

const recordKinds = ["decision.asked", "request.done", "notice", "product.answered"] as const
const kinds = [...recordKinds, ...teamKindNames]

/** Less than what the other side waits before it takes the connection for dead. */
const beat = "15 seconds"

const signal = Effect.fnUntraced(function*({ kind: said, seq, subject }: EventRow, kind: MarkKind, hash: Sha256, onlyWaits = false) {
  const shown = yield* (yield* Store).row("shown", { item: itemOf(kind, subject), text_hash: hash })
  return { seq, mark: markOf(kind, subject, hash), kind: said, wakes: shown === undefined && !onlyWaits } satisfies Signal
})

/** The line of a message about a record, while the record still waits. */
const ofRecord = Effect.fnUntraced(function*(event: EventRow) {
  const records = yield* Records
  if (event.kind === "decision.asked") {
    const found = yield* records.find("decision", event.subject)
    return found?.value.header.state === "asked" ? [yield* signal(event, "decision", decisionHash(found.value))] : []
  }
  if (event.kind === "request.done") {
    const found = yield* records.find("request", event.subject)
    return found?.value.header.state === "done" ? [yield* signal(event, "request", doneHash(found.value))] : []
  }
  if (event.kind === "product.answered") {
    // Of a question it goes to who asked, and of a sheet that has a new round its text is about to change
    const ask = yield* records.find("product-ask", event.subject)
    const hash = ask === undefined ? undefined : yield* toRead(ask)
    return hash === undefined ? [] : [yield* signal(event, "product", hash)]
  }
  const found = yield* records.find("notice", event.subject)
  if (found === undefined || found.value.header.state === "withdrawn") return []
  const one = yield* signal(event, "notice", noticeHash(found.value))
  // Once it was seen there is nothing to do about it
  return one.wakes ? [{ ...one, wakes: found.value.header.kind !== "notice" }] : []
})

/** What is open and was said after that position, in its order. Of one that was said again, the last time. */
const signalsAfter = Effect.fnUntraced(function*(after: number) {
  // No event has the position 0, and the store takes only the ones that one can have
  const since = after === 0 ? {} : { seq: { after } }
  const events = yield* (yield* Store).rows("event", { kind: { in: kinds }, ...since }, { order: ["seq"] })
  if (events.length === 0) return { signals: [], last: after }
  const last = events.at(-1)!.seq
  const ofRecords = events.filter(({ kind }) => recordKinds.some((one) => one === kind))
  const latest = [...new Map(ofRecords.map((event) => [`${event.kind} ${event.subject}`, event])).values()]
  const records = (yield* Effect.forEach(latest, ofRecord)).flat()
  const team = ofRecords.length === events.length ? [] : (yield* teamMessages).filter(({ seq }) => seq > after && seq <= last)
  const signals: ReadonlyArray<Signal & { readonly seq: number }> = [
    ...records,
    ...team.map(({ isShown, row, seq }) => ({ seq, mark: teamMark(row), kind: row.kind, wakes: !isShown && row.wakes !== "no" }))
  ]
  return { signals: signals.toSorted((a, b) => a.seq - b.seq), last }
})

/** The first port of each product that is running: the one that a browser of another computer opens. */
const alive = Effect.gen(function*() {
  const serving = yield* (yield* Store).rows("serve", { state: "ready" }, { order: ["port_base"] })
  return { at: yield* nowTime, serving: serving.flatMap(({ port_base }) => (port_base === null ? [] : [port_base])) } satisfies Signal
})

export const followInbox = (after: number) =>
  Stream.unwrap(Effect.gen(function*() {
    const store = yield* Store
    // An event is looked at once: what it says is written before it, or together with it
    const arrives = store.changes.pipe(
      Stream.mapAccumEffect(() => after, (last) => Effect.map(signalsAfter(last), (found) => [found.last, found.signals] as const))
    )
    return Stream.concat(
      Stream.make<[Signal]>({ version }),
      Stream.merge(arrives, Stream.fromEffectSchedule(alive, Schedule.spaced(beat)))
    )
  }))
