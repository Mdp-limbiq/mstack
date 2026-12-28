import { Effect, Option, Schema } from "effect"
import type { Caller } from "../program/caller.ts"
import type { Call } from "../program/contract.ts"
import { Address } from "../schema/address.ts"
import { lowerHeadings, titleOf } from "../schema/body.ts"
import { canonical } from "../schema/hash.ts"
import { DatedId, ItemId } from "../schema/ids.ts"
import { decisionRecord, splitHeader } from "../schema/records/index.ts"
import type { Decision, DecisionKind, DecisionOption } from "../schema/records/decision.ts"
import type { Notice, NoticeKind } from "../schema/records/notice.ts"
import type { RecordOf } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { asWritten, nowTime, refuse, refuseKeys } from "./check-text.ts"
import { alreadySo, carryOut, toDo } from "./intents.ts"
import { decisionHash, itemOf, noticeHash } from "./marks.ts"
import { firstLine, slugOf } from "./titles.ts"

// What the team writes for the owner: a decision, and a notice that asks for nothing. The rules of each record are of its
// schema. Here is what only shows when it is held against what the owner was asked before.

const controller = Address.make("controller")
const generalCto = "general-cto"

/** Who gets the answer. The contract lets in the CTOs and the supervisor. */
const senderOf = (caller: Caller): Address | "supervisor" => (caller._tag === "Role" ? Address.make(caller.address) : "supervisor")
const isInfrastructure = (caller: Caller) => caller._tag === "Role" && caller.role === "infrastructure-cto"
/** What costs money at a provider, and what only the owner can do in an account of his. */
const ofInfrastructure: ReadonlySet<DecisionKind> = new Set(["money", "step"])

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim()
/** Two ways to write a question that a person reads as the same one. */
const alike = (question: string) => question.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim()

const today = Effect.map(nowTime, (now) => now.slice(0, 10))

/** The first name of that day that nobody has: `<name>`, `<name>-2`… */
export const freeId = Effect.fnUntraced(function*(kind: "decision" | "notice" | "pending", name: string) {
  const records = yield* Records
  for (let count = 1;; count += 1) {
    const id = DatedId.make(count === 1 ? name : `${name}-${count}`)
    if ((yield* records.find(kind, id)) === undefined) return id
  }
})

// ---------------------------------------------------------------- a decision

export interface NewDecision {
  readonly kind: DecisionKind
  readonly question: string
  readonly case?: string | undefined
  readonly options: ReadonlyArray<DecisionOption>
  readonly blocks?: ReadonlyArray<string> | undefined
  readonly replaces?: DatedId | undefined
  readonly architecture?: DatedId | undefined
}

const itemsOf = Effect.fnUntraced(function*(blocks: ReadonlyArray<string>) {
  const records = yield* Records
  return yield* Effect.forEach([...new Set(blocks)], (one) =>
    Effect.gen(function*() {
      const id = Option.getOrUndefined(Schema.decodeUnknownOption(ItemId)(one))
      if (id !== undefined && (yield* records.find("backlog", id)) !== undefined) return id
      return yield* refuse("no-such-item", `There is no item \`${one}\``, "Give in `blocks` the ids of items of the backlog, or leave it out")
    }))
})

/** Keeps the decision and sends it. One that the owner answered before gives that answer, and asks nothing. The same question that is still open is the same decision, with its new text if it has one. */
export const askOwner = Effect.fnUntraced(function*(given: NewDecision, call: Call) {
  if (isInfrastructure(call.caller) && !ofInfrastructure.has(given.kind)) {
    return yield* refuse(
      "only-money-or-step",
      `The infrastructure CTO asks the owner what costs money and the steps of his own accounts, and this is of the kind \`${given.kind}\``,
      "Tell the general CTO, with `send`: it speaks with the owner about the rest"
    )
  }
  const itsCase = asWritten(given.case ?? "").trim()
  yield* refuseKeys(given.question, itsCase, ...given.options.flatMap(({ cost = "", picture = "", text }) => [text, cost, picture]))
  const from = senderOf(call.caller)
  const records = yield* Records
  const question = oneLine(given.question)
  if (alike(question) === "") {
    return yield* refuse("decision-question", `«${question}» asks nothing: it has no words`, "Give in `question` the question, in one sentence")
  }
  const { options, replaces } = given
  const body = {
    before: `# ${question}\n\n`,
    sections: itsCase === "" ? [] : [{ heading: "Caso", text: `\n${lowerHeadings(itsCase, 3)}\n` }]
  }
  const name = `${yield* today}-${slugOf(question) || "decision"}`

  let id = DatedId.make(name)
  let answered: string | undefined
  const judge = Effect.gen(function*() {
    const blocks = yield* itemsOf(given.blocks ?? [])
    const all = yield* records.list("decision")
    if (replaces !== undefined && all.find((one) => one.id === replaces)?.value.header.answer == null) {
      return yield* refuse(
        "no-such-decision",
        `There is no decision \`${replaces}\` with an answer that this one could change`,
        "Name in `replaces` the one that the owner answered, or leave it out"
      )
    }
    const same = all.filter(({ value }) => alike(titleOf(value) ?? "") === alike(question))
    const open = same.filter((one) => one.value.header.state === "asked")
    // Its own one that is still open comes first: the owner may have answered the same question of another CTO
    const own = open.find(({ value }) => value.header.asked_by === from)
    const changed = new Set([replaces, ...all.map(({ value }) => value.header.replaces)])
    const before = same.find((one) => one.value.header.answer !== null && !changed.has(one.id as DatedId))
    if (own === undefined && before !== undefined) {
      id = before.id as DatedId
      answered = `${before.value.header.answer!.key}, «${oneLine(before.value.header.answer!.words)}»`
      return alreadySo
    }
    const header: Decision = {
      format: "2.0",
      rev: 1,
      kind: given.kind,
      state: "asked",
      asked_by: from,
      blocks,
      ...(replaces === undefined ? {} : { replaces }),
      ...(given.architecture === undefined ? {} : { architecture: given.architecture }),
      options,
      answer: null
    }
    const value: RecordOf<Decision> = { header, ...body }
    const message = { kind: "decision.asked", from, to: controller, subject: "", body: { decision: "" as DatedId } } as const
    const send = (to: DatedId) => ({ ...message, subject: to, body: { decision: to } })

    const isIt = (one: RecordOf<Decision>) => decisionHash(one) === decisionHash(value)
    // The answer goes to who asked, with a copy to the general CTO, that also acts on what the supervisor asked. Another
    // line CTO would not get it, so what it asks is another decision, also with the same words
    const equal = from === generalCto || from === "supervisor" ? open.find((one) => isIt(one.value)) : undefined
    const mine = own ?? equal ?? (from === generalCto ? open[0] : undefined)
    if (mine === undefined) {
      id = yield* freeId("decision", name)
      return toDo({ by: from, says: `Ask the owner: ${id}`, records: [{ kind: "decision", id, rev: 0, value }], message: send(id) })
    }
    id = mine.id as DatedId
    const its = mine.value.header
    // What is left out stays, and nobody takes out what another one said that waits
    const waiting = given.blocks === undefined ? its.blocks : its.asked_by === from ? blocks : [...new Set([...its.blocks, ...blocks])]
    const now: Decision = {
      ...splitHeader(decisionRecord, its).more,
      ...header,
      rev: its.rev,
      asked_by: its.asked_by,
      blocks: waiting,
      ...(replaces === undefined && its.replaces !== undefined ? { replaces: its.replaces } : {})
    }
    if (isIt(mine.value) && canonical(now) === canonical(its)) return alreadySo
    return toDo({
      by: from,
      says: `Correct what is asked in ${id}`,
      records: [{ kind: "decision", id, rev: now.rev, value: { ...mine.value, ...body, header: now } }],
      // What the owner reads is as it was
      ...(isIt(mine.value) ? {} : { message: send(id) })
    })
  })
  return yield* carryOut(call, { kind: "answer", subject: name }, judge, Effect.sync(() => (answered === undefined ? { id } : { id, answered })))
})

// ---------------------------------------------------------------- a notice

export interface NewNotice {
  readonly kind: NoticeKind
  /** The first line is its title. */
  readonly text: string
  readonly evidence?: ReadonlyArray<string> | null | undefined
}

export const notifyOwner = Effect.fnUntraced(function*(given: NewNotice, call: Call) {
  const lines = (given.evidence ?? []).map(oneLine).filter((line) => line !== "")
  yield* refuseKeys(given.text, ...lines)
  const from = senderOf(call.caller)
  const title = firstLine(given.text)
  const written = given.text.split("\n")
  const rest = written.slice(written.findIndex((line) => firstLine(line) !== "") + 1).join("\n")
  const [first, ...others] = lines
  const header: Notice = {
    format: "2.0",
    rev: 1,
    kind: given.kind,
    ...(first === undefined ? {} : { evidence: [first, ...others] })
  }
  const value: RecordOf<Notice> = { header, before: `${title === "" ? "" : `# ${title}\n\n`}${lowerHeadings(rest.trim(), 3)}\n`, sections: [] }
  const records = yield* Records
  const store = yield* Store
  const day = yield* today
  const name = `${day}-${slugOf(title) || "notice"}`

  let id = DatedId.make(name)
  const judge = Effect.gen(function*() {
    // The same one on the same day is a call that was repeated, while it still waits. Once the owner saw it, or it was
    // withdrawn, it is something that happened again
    const hash = noticeHash(value)
    const again = (yield* records.list("notice")).filter((one) =>
      one.id.startsWith(day) && one.value.header.state !== "withdrawn" && noticeHash(one.value) === hash)
    const waits = yield* Effect.filter(again, ({ id }) =>
      Effect.map(store.row("shown", { item: itemOf("notice", id), text_hash: hash }), (shown) => shown === undefined))
    const same = waits[0]
    if (same !== undefined) {
      id = same.id as DatedId
      return alreadySo
    }
    id = yield* freeId("notice", name)
    return toDo({
      by: from,
      says: `Tell the owner: ${id}`,
      records: [{ kind: "notice", id, rev: 0, value }],
      message: { kind: "notice", from, to: controller, subject: id, body: { notice: id, kind: given.kind } }
    })
  })
  return yield* carryOut(call, { kind: "answer", subject: name }, judge, Effect.sync(() => ({ id })))
})
