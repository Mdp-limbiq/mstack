import { Effect, Stream } from "effect"
import { dealsWith, findAddress, isNobody, isOver, reportsTo } from "../core/addresses.ts"
import { freeId } from "../core/owner/ask.ts"
import { asWritten, nowTime, refuse, refuseKeys } from "../core/owner/check-text.ts"
import { carryOut, toDo } from "../core/owner/intents.ts"
import { slugOf } from "../core/owner/titles.ts"
import { announcement, channelOfHolder, factKey, stateOf, subjectOf, textOf } from "../core/pending/now.ts"
import { reasonFor, reminder } from "../core/pending/reason.ts"
import { ctos } from "../core/program/caller.ts"
import { program } from "../core/program/contract.ts"
import type { Call } from "../core/program/contract.ts"
import { pending } from "../core/program/contracts/pending.ts"
import type { InputOf } from "../core/program/fields.ts"
import { Address, roleOf } from "../core/schema/address.ts"
import type { Sender } from "../core/schema/address.ts"
import { parseBody } from "../core/schema/body.ts"
import { Misused } from "../core/schema/errors.ts"
import type { DatedId } from "../core/schema/ids.ts"
import { printMessageBody, refuseMessageText } from "../core/schema/message-text.ts"
import { printRecord } from "../core/schema/records/index.ts"
import { pendingRecord } from "../core/schema/records/pending.ts"
import type { Pending } from "../core/schema/records/pending.ts"
import { Records } from "../core/services/records.ts"
import type { ValueOf } from "../core/services/records.ts"
import type { NewMessage } from "../core/services/store.ts"
import { teamSide } from "./owner-side/layer.ts"

const sender = Effect.fnUntraced(function*({ caller }: Call) {
  if (caller._tag === "Role") return Address.make(caller.address)
  if (caller._tag === "Controller") return Address.make("controller")
  if (caller._tag === "Supervisor") return "supervisor" as const
  return yield* new Misused({ says: "Only a role, the controller or the supervisor has pending work" })
})

/** Being able to ask a question does not let a role assign work. */
const mayGive = Effect.fnUntraced(function*(from: Sender, to: Address) {
  const there = yield* findAddress(to)
  if (isNobody(there)) return yield* refuse("no-such-address", `Nobody is at ${to}: ${there.nobody}`, "Give it to whoever has that work now")
  if (from === "supervisor" || from === to) return there
  if ((from === "controller" || ctos.some((cto) => cto === roleOf(from))) && (yield* isOver(from, to)) && (yield* dealsWith(from, to))) return there
  return yield* refuse("not-your-address", `${from} cannot give work to ${to}`,
    "A CTO can give it to a role under it, the controller to the general CTO, the supervisor to any role, and each role to itself")
})

const check = Effect.fnUntraced(function*(text: string) {
  const wrong = refuseMessageText(text)
  if (wrong !== undefined) return yield* wrong
  if (text.trim() === "") return yield* refuse("empty-text", "There is no text", "Say what is owed or why it ended")
})

/** The intent keeps both texts. Check the whole message before writing even that first copy. */
const checked = Effect.fnUntraced(function*(value: ValueOf<"pending">, message: NewMessage | undefined) {
  yield* refuseKeys(yield* Effect.fromResult(printRecord(pendingRecord, value)))
  if (message !== undefined) yield* check(yield* Effect.fromResult(printMessageBody(message.kind, message.body)))
})

const closed = (id: string) => refuse("pending-closed", `Pending ${id} has already ended`, "See it with `pending list --all`")

/** The answer intents also carry notices. A separate subject lets a duty speak even if this call died after the write. */
const give = Effect.fnUntraced(function*({ address, about, by, text }: InputOf<typeof pending.forms.give.input>, call: Call) {
  const from = yield* sender(call)
  yield* check(text)
  const there = yield* mayGive(from, address)
  const at = yield* nowTime
  const name = `${at.slice(0, 10)}-${slugOf(text) || "pending"}`
  let id: DatedId
  const judge = Effect.gen(function*() {
    id = yield* freeId("pending", name)
    const header: Pending = {
      format: "2.0", rev: 1, given_by: from, given_at: at, holder: address, about: about ?? null, by: by ?? null, state: "open", closed: null,
      ...(roleOf(address) === "operator" ? { runbook_cto: there.above[0]! } : {})
    }
    if ((yield* stateOf(header)) !== "open") return yield* closed(id)
    const value = { header, ...parseBody(text) }
    const message = announcement(id, value, from === address || (by !== undefined && Date.parse(by) > Date.parse(at)))
    yield* checked(value, message)
    return toDo({ by: from, says: `Give ${id} to ${address}`, records: [{ kind: "pending", id, rev: 0, value }], message })
  })
  return yield* carryOut(call, { kind: "answer", subject: `pending/give/${name}` }, judge, Effect.sync(() => ({ id })))
})

/** A note is a reply with no question. The supervisor has its own one-way messages. */
const note = (id: DatedId, from: Sender, to: Address, holder: Address, state: "done" | "dropped", line: string): NewMessage => {
  const subject = subjectOf(id)
  const text = `${subject} ${state} by ${from}: ${line}`
  const route = { to, subject, ...channelOfHolder(holder) }
  return from === "supervisor"
    ? { kind: "happened", from, ...route, body: { what: "pending.dropped", about: subject, facts: { pending: id }, line: text } }
    : { kind: "reply", from, ...route, body: { text } }
}

/** A final newline from the shell is not a second line. */
const oneLine = Effect.fnUntraced(function*(text: string, satisfy: string) {
  yield* check(text)
  const line = asWritten(text)
  if (/[\r\n]/.test(line)) return yield* refuse("one-line", "There is more than one line", satisfy)
  return line
})

/** Each try must see the revision it is about to change. */
const findPending = Effect.fnUntraced(function*(id: DatedId) {
  const found = yield* (yield* Records).find("pending", id)
  if (found === undefined) return yield* refuse("no-such-pending", `There is no pending ${id}`, "Copy its id from `pending list`")
  return found
})

/** At the new hour the record's new revision gives the holder fresh attempts. */
const later = Effect.fnUntraced(function*({ id, by, text }: InputOf<typeof pending.forms.later.input>, call: Call) {
  const from = yield* sender(call)
  const line = text === undefined ? undefined : yield* oneLine(text, "Say what it waits for in one line")
  const judge = Effect.gen(function*() {
    const found = yield* findPending(id)
    const { header } = found.value
    if ((yield* stateOf(header)) !== "open") return yield* closed(id)
    if (from !== header.holder && from !== header.given_by) {
      return yield* refuse("not-your-pending", `Only the holder or giver can put off ${id}`, `Ask ${header.holder} to put it off`)
    }
    const at = yield* nowTime
    if (Date.parse(by) <= Date.parse(at)) return yield* new Misused({ says: "Give a future UTC time with `--by`" })
    const body = line === undefined ? found.value : parseBody(`${textOf(found.value)}\n\n${at} ${from}: ${line}`)
    const value = { ...body, header: { ...header, by } }
    yield* checked(value, undefined)
    return toDo({ by: from, says: `Put off ${id} until ${by}`, records: [{ kind: "pending", id, rev: header.rev, value }] })
  })
  return yield* carryOut(call, { kind: "answer", subject: subjectOf(id) }, judge, Effect.succeed({ id, state: "open" as const, by }))
})

const close = <S extends "done" | "dropped">(state: S) => Effect.fnUntraced(function*({ id, text }: InputOf<typeof pending.forms.done.input>, call: Call) {
  const from = yield* sender(call)
  const line = yield* oneLine(text, "Say what you did or why you dropped it in one line")
  const judge = Effect.gen(function*() {
    const found = yield* findPending(id)
    const { header } = found.value
    // The sweep may have withdrawn the work between the holder doing it and recording what it did.
    const withdrawn = state === "done" && header.state === "dropped" && header.closed?.by === "supervisor" &&
      header.ended_to === undefined && factKey(id, header) !== undefined
    if (!withdrawn && (yield* stateOf(header)) !== "open") return yield* closed(id)
    const who = state === "done" ? header.holder : header.given_by
    if (who !== from) return yield* refuse("not-your-pending", `Only ${who} can mark ${id} ${state}`, `Ask ${who} to do it`)
    if (state === "done" && !withdrawn) {
      const reason = yield* reasonFor(found)
      if (reason !== undefined) return yield* refuse("fact-holds", `The fact behind pending ${id} still holds`, reminder(reason.text))
    }
    const to = state === "done" ? yield* reportsTo(header) : header.holder
    const message = to === undefined ? undefined : note(id, from, to, header.holder, state, line)
    const value = { ...found.value, header: { ...header, state, closed: { by: from, at: yield* nowTime, line } } }
    yield* checked(value, message)
    return toDo({
      by: from, says: `Mark ${id} ${state}`,
      records: [{ kind: "pending", id, rev: header.rev, value }],
      ...(message === undefined ? {} : { message })
    })
  })
  return yield* carryOut(call, { kind: "answer", subject: subjectOf(id) }, judge, Effect.succeed({ id, state }))
})

export default program(pending, {
  give: { run: give, print: ({ id }) => id },
  later: { run: later },
  done: { run: close("done") },
  drop: { run: close("dropped") },
  list: {
    run: ({ all }, call) => Stream.fromIterableEffect(Effect.gen(function*() {
      const from = yield* sender(call)
      const rows = []
      for (const { id, value } of yield* (yield* Records).list("pending")) {
        const { header } = value
        if (header.given_by !== from && header.holder !== from) continue
        const state = yield* stateOf(header)
        if (all || state === "open") rows.push({ ...header, id: id as DatedId, state, text: textOf(value) })
      }
      return rows
    })),
    print: ({ id, given_by, holder, state, about, by, text, closed }) =>
      `${id} [${state}] ${given_by} → ${holder}${about === null ? "" : ` about ${about}`}${by === null ? "" : ` by ${by}`}\n${text}` +
      (closed === null ? "" : `\n${closed.at} ${closed.by}: ${closed.line}`)
  }
}, teamSide)
