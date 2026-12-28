import { Effect, Schema } from "effect"
import { nameOf } from "../program/caller.ts"
import type { Call } from "../program/contract.ts"
import type { InboxItem } from "../program/contracts/inbox.ts"
import { Place } from "../program/place.ts"
import { Address } from "../schema/address.ts"
import { printBody, titleOf } from "../schema/body.ts"
import type { Body } from "../schema/body.ts"
import { Uuid } from "../schema/ids.ts"
import type { Sha256 } from "../schema/ids.ts"
import { isByPage } from "../releases/by-page.ts"
import { releasing } from "../schema/records/decision.ts"
import type { NoticeKind } from "../schema/records/notice.ts"
import type { RequestLimit } from "../schema/records/request.ts"
import { toRead } from "../product/now.ts"
import { openSheet } from "../product/route.ts"
import { answered } from "../schema/records/product-ask.ts"
import { under } from "../schema/records/record.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { askedDecisions, saidAt, toConfirmSince } from "./asked.ts"
import { refuse } from "./check-text.ts"
import { decisionHash, doneHash, itemOf, markOf, noticeHash, readMark, sheetHash, sheetText, shortHash, toConfirm, trialHash } from "./marks.ts"
import { requestText } from "./requests.ts"
import { isTeamKind, teamItems, teamKinds } from "./team.ts"
import { milestoneTitle, requestTitle } from "./titles.ts"
import { refuseIfNotYours } from "./yours.ts"

type Item = typeof InboxItem.Type

/** The body less its title, that is said apart. */
const rest = (body: Body): string => printBody({ ...body, before: body.before.replace(/^# +.*\S.*$/m, "") }).trim()

/** The text of the limit in the owner's language, for whoever has to confirm it. */
export const limitText = Effect.fnUntraced(function*(limit: RequestLimit | null) {
  if (limit === null) return undefined
  const text = yield* (yield* OwnerText).group("inbox")
  return text.limit({ notBetween: limit.not_between, untilUsedPercent: limit.until_used_percent })
})

const oneDecision = Effect.gen(function*() {
  const [first, ...others] = yield* askedDecisions
  if (first === undefined) return []
  const text = yield* (yield* OwnerText).group("inbox")
  const { record: { id, value }, since } = first
  const question = titleOf(value) ?? id
  const options = value.header.options === "not recorded" ? [] : value.header.options
  const approve = value.header.release !== undefined && !isByPage(value) ? `mstack release approve ${value.header.release} or ` : ""
  return [{
    mark: markOf("decision", id, decisionHash(value)),
    class: "decision" as const,
    text: text.decision({
      question,
      // The heading of the case says nothing to the owner
      body: rest({ before: value.before, sections: [] }) + value.sections.map((one) => `\n\n${one.text.trim()}`).join(""),
      options: options.map((one) => ({ key: one.key, text: one.text, cost: one.cost, recommended: one.recommended === true, picture: one.picture, sets: one.sets }))
    }),
    question,
    since,
    next: `${approve}mstack answer ${id} --option <${[...options.map((one) => one.key).filter((key) => value.header.release === undefined || key !== releasing), "other"].join("|")}>`,
    more: others.length
  }]
})

const byAge = (a: { readonly since: string; readonly mark: string }, b: { readonly since: string; readonly mark: string }) =>
  a.since === b.since ? (a.mark < b.mark ? -1 : 1) : a.since < b.since ? -1 : 1

const requests = Effect.gen(function*() {
  const text = yield* (yield* OwnerText).group("inbox")
  const all = yield* (yield* Records).list("request")

  const done = yield* Effect.forEach(all.filter(({ value }) => value.header.state === "done"), ({ id, value }) =>
    Effect.map(saidAt("request.done", id), (since) => ({
      mark: markOf("request", id, doneHash(value)),
      class: "request-done" as const,
      text: text.requestDone({ title: requestTitle(value), asked: requestText(value), evidence: value.header.evidence ?? [] }),
      since,
      next: `mstack request accept|return ${id}`
    })))

  const drafts = yield* Effect.forEach(all, (record) =>
    Effect.gen(function*() {
      const { id, value } = record
      const hash = toConfirm(value)
      if (hash === undefined) return []
      const { limit, limit_draft, product_asked } = value.header
      return [{
        mark: markOf("request", id, hash),
        class: "request-draft" as const,
        text: limit_draft === null
          ? text.requestDraft({ text: requestText(value), limit: yield* limitText(limit), product: product_asked ?? undefined })
          : text.limitDraft({ title: requestTitle(value), before: yield* limitText(limit), limit: (yield* limitText(limit_draft))! }),
        since: yield* toConfirmSince(record),
        next: `mstack request confirm ${id} --text ${shortHash(hash)}`
      }]
    }))
  return { done: done.sort(byAge), drafts: drafts.flat().sort(byAge) }
})

const noticeOrder: ReadonlyArray<NoticeKind> = ["stopped", "spending", "milestone", "notice"]

const unseenNotices = Effect.gen(function*() {
  const store = yield* Store
  const text = yield* (yield* OwnerText).group("inbox")
  const all = yield* Effect.forEach(yield* (yield* Records).list("notice"), (record: KeptRecord<"notice">) =>
    Effect.gen(function*() {
      const { id, value } = record
      const hash = noticeHash(value)
      if (value.header.state === "withdrawn") return []
      if ((yield* store.row("shown", { item: itemOf("notice", id), text_hash: hash })) !== undefined) return []
      const mark = markOf("notice", id, hash)
      const { evidence, kind } = value.header
      return [{
        kind,
        mark,
        class: "notice" as const,
        text: text.notice({ kind, title: titleOf(value) ?? id, body: rest(value), evidence: evidence ?? [] }),
        since: yield* saidAt("notice", id),
        next: `mstack inbox --shown ${mark}`
      }]
    }))
  return all.flat().sort((a, b) => noticeOrder.indexOf(a.kind) - noticeOrder.indexOf(b.kind) || byAge(a, b))
    .map(({ kind: _, ...item }) => item)
})

/** The sheet of the product, whole, while the owner has the turn. While the role has it, that text is about to change. */
const sheetToRead = Effect.gen(function*() {
  const records = yield* Records
  const ask = openSheet(yield* records.list("product-ask"))
  const sheet = ask?.value.header.state === "answered" ? yield* records.find("product") : undefined
  if (ask === undefined || sheet === undefined) return []
  const hash = sheetHash(sheet.value)
  return [{
    mark: markOf("product", ask.id, hash),
    class: "product" as const,
    text: sheetText(sheet.value),
    since: yield* saidAt("product.answered", ask.id),
    next: `mstack product reply ${ask.id}, or mstack product close ${ask.id} --text ${shortHash(hash)}`
  }]
})

/** What the role says of each milestone that it tried, until the owner answers. */
const trialsToRead = Effect.gen(function*() {
  const text = yield* (yield* OwnerText).group("inbox")
  const trials = (yield* (yield* Records).list("product-ask")).filter(({ value: { header } }) => header.for === "trial" && header.state === "answered")
  return yield* Effect.forEach(trials, ({ id, value }) =>
    Effect.gen(function*() {
      return {
        mark: markOf("product", id, trialHash(value)),
        class: "product" as const,
        text: text.trial({ title: yield* milestoneTitle(value.header.milestone!), says: under(value, answered) }),
        since: yield* saidAt("product.answered", id),
        next: `mstack product close ${id}`
      }
    }))
})

/** What needs the owner or the controller, in the order in which it is shown. */
export const inboxItems = Effect.gen(function*() {
  const { name } = yield* (yield* Place).project
  const { done, drafts } = yield* requests
  const all: ReadonlyArray<Omit<Item, "project">> = [...yield* oneDecision, ...yield* sheetToRead, ...yield* trialsToRead, ...yield* teamItems, ...done, ...yield* unseenNotices, ...drafts]
  return all.map((item): Item => ({ project: name, ...item }))
})

// ---------------------------------------------------------------- what was shown

/** The mark is of a message of the team, and not of a record. */
const isMessage = (kind: string) => Object.values(teamKinds).some((one) => one === kind)

/** What the owner can have read of a record: a request has one text to confirm, and another one when it is finished. */
const readable = Effect.fnUntraced(function*(kind: string, id: string) {
  const records = yield* Records
  switch (kind) {
    case "decision": {
      const found = yield* records.find(kind, id)
      return found === undefined ? [] : [decisionHash(found.value)]
    }
    case "notice": {
      const found = yield* records.find(kind, id)
      return found === undefined ? [] : [noticeHash(found.value)]
    }
    case "product": {
      const ask = yield* records.find("product-ask", id)
      const hash = ask === undefined ? undefined : yield* toRead(ask)
      return hash === undefined ? [] : [hash]
    }
    case "request": {
      const found = yield* records.find(kind, id)
      return found === undefined ? [] : [toConfirm(found.value), doneHash(found.value)].filter((one): one is Sha256 => one !== undefined)
    }
    default: {
      if (!isMessage(kind) || !Schema.is(Uuid)(id)) return []
      const row = yield* (yield* Store).row("outbox", { message: id, address: Address.make("controller") })
      return row !== undefined && isTeamKind(row.kind) && teamKinds[row.kind] === kind ? [row.body_sha256] : []
    }
  }
})

export const notRegistered = refuse(
  "not-registered",
  "Only the chat that is registered for the project shows things to the owner",
  "Register this chat with `mstack controller here --tool claude|codex`, or do it from the one that is"
)
export const textChanged = (item: string) =>
  refuse("text-changed", `\`${item}\` does not say now what that mark is of`, "Look at `mstack inbox` again, and show the owner what it prints now")

/**
 * Keeps that the owner saw it. `answer` gives the output of the program, whole, because a call that is repeated gets what is
 * kept here. It takes the item, that is not in the store yet.
 */
export const markShown = Effect.fnUntraced(function*<A, E, R>(mark: string, call: Call, answer: (item: string) => Effect.Effect<A, E, R>) {
  const who = nameOf(call.caller)
  if (who !== "owner" && who !== "controller") {
    return yield* notRegistered
  }
  yield* refuseIfNotYours(call.caller)
  const { hash, id, kind } = readMark(mark)!
  const text_hash = (yield* readable(kind, id)).find((one) => shortHash(one) === hash)
  if (text_hash === undefined) {
    return yield* textChanged(`${kind}/${id}`)
  }
  const item = itemOf(kind as "decision", id)
  const output = yield* answer(item)
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("shown", { item, text_hash })) === undefined) yield* tx.insert("shown", { item, text_hash, at: tx.at })
      yield* tx.update(
        "inbox",
        {
          address: Address.make("controller"),
          // What was asked of the product role may have the id of a request
          ...(isMessage(kind) ? { message: id as Uuid } : { subject: id as never, kind: kind === "product" ? "product.answered" : { not: "product.answered" } }),
          state: { in: ["waiting", "given"] }
        },
        { state: "done" }
      )
      const kept = call.kept?.(output)
      if (kept !== undefined) yield* tx.keepCall(kept)
    })
  )
  return output
})
