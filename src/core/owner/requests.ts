import { Array as Arr, Effect } from "effect"
import type { Call } from "../program/contract.ts"
import { Address } from "../schema/address.ts"
import { lowerHeadings } from "../schema/body.ts"
import { canonical } from "../schema/hash.ts"
import { DatedId } from "../schema/ids.ts"
import { requestRecord } from "../schema/records/request.ts"
import type { Request, RequestLimit, RequestState } from "../schema/records/request.ts"
import { under } from "../schema/records/record.ts"
import type { RecordOf } from "../schema/records/record.ts"
import { hasProduct, noProduct } from "../product/now.ts"
import { withdrawFromSheet } from "../product/withdraw.ts"
import { settings } from "../settings.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord } from "../services/records.ts"
import { asWritten, forMessage, nowTime, refuse, refuseKeys } from "./check-text.ts"
import { alreadySo, carryOut, toDo } from "./intents.ts"
import { limitOf } from "./limit.ts"
import type { GivenLimit } from "./limit.ts"
import { limitHash, requestHash, shortHash, toConfirm } from "./marks.ts"
import { firstLine, shorten, slugOf } from "./titles.ts"
import { refuseIfNotYours } from "./yours.ts"

// The steps of a request. Each one looks at the record and says what has to be written; `carryOut` does it once.

const controller = Address.make("controller")
const generalCto = Address.make("general-cto")

export const requestText = (record: RecordOf<Request>): string => under(record, "Pedido")

export const findRequest = Effect.fnUntraced(function*(id: DatedId) {
  const found = yield* (yield* Records).find("request", id)
  return found ?? (yield* refuse("no-such-request", `There is no request \`${id}\``, "Look at them with `mstack record list request`"))
})

export const withHeader = ({ id, value }: KeptRecord<"request">, header: Partial<Request>): NewRecord => ({
  kind: "request",
  id,
  rev: value.header.rev,
  value: { ...value, header: { ...value.header, ...header } }
})

// ---------------------------------------------------------------- the owner's side

const written = (text: string): Pick<RecordOf<Request>, "before" | "sections"> => {
  const whole = lowerHeadings(asWritten(text).trim(), 3)
  return { before: `# ${shorten(firstLine(whole), 80)}\n\n`, sections: [{ heading: "Pedido", text: `\n${whole}\n` }] }
}

const newRequest = (text: string, limit: RequestLimit | null, product: string | null): RecordOf<Request> => ({
  header: {
    format: "2.0",
    rev: 1,
    state: "draft",
    items: [],
    limit,
    limit_draft: null,
    evidence: null,
    tried: null,
    ...(product === null ? {} : { product_asked: product })
  },
  ...written(text)
})

const onlyItsLimit = (id: string, state: RequestState) =>
  refuse(
    "already-taken",
    `The request \`${id}\` is \`${state}\`, and its text does not change any more`,
    ["confirmed", "taken"].includes(state)
      ? "Its limit changes with `limit` in the header, and no text. Anything else that the owner changes, tell it to the general CTO: `mstack send general-cto`"
      : "Draft another request"
  )

export interface Draft {
  readonly id: DatedId
  readonly text: string
  readonly limit: RequestLimit | null
  /** The owner's words, when they asked for the product role. */
  readonly product: string | null
  readonly hash: string
}

/** As the header of `request draft` has it. Undefined: it stays as it was. */
interface GivenDraft {
  readonly text: string
  readonly limit?: GivenLimit | null | undefined
  readonly product?: string | null | undefined
}

/** What the program prints of a draft, whole: a call that is repeated gets what is kept with the change. */
type Printed<A, E, R> = (draft: Draft) => Effect.Effect<A, E, R>

const draftNew = Effect.fnUntraced(function*<A, E, R>({ limit: given, product = null, text }: GivenDraft, call: Call, printed: Printed<A, E, R>) {
  const records = yield* Records
  const limit = given === undefined || given === null ? null : yield* limitOf(given)
  const value = newRequest(text, limit, product)
  const hash = requestHash(requestText(value), limit, product)
  const day = (yield* nowTime).slice(0, 10)
  const name = `${day}-${slugOf(firstLine(text)) || "request"}`

  // The same text on the same day is the same draft, so a call that is repeated makes no second one
  let id = DatedId.make(name)
  const judge = Effect.gen(function*() {
    for (let count = 1;; count += 1) {
      id = DatedId.make(count === 1 ? name : `${name}-${count}`)
      const found = yield* records.find("request", id)
      if (found === undefined) {
        return toDo({ by: controller, says: `Draft the request ${id}`, records: [{ kind: "request", id, rev: 0, value }] })
      }
      if (found.value.header.state === "draft" && toConfirm(found.value) === hash) return alreadySo
    }
  })
  return yield* carryOut(call, { kind: "request", subject: name }, judge, Effect.suspend(() =>
    printed({ id, text: requestText(value), limit, product, hash: shortHash(hash) })))
})

const correct = Effect.fnUntraced(function*<A, E, R>(
  id: DatedId,
  { limit: given, product: said, text }: GivenDraft,
  call: Call,
  printed: Printed<A, E, R>
) {
  const wanted = given === undefined || given === null ? given : yield* limitOf(given)
  let draft: Draft | undefined
  const judge = Effect.gen(function*() {
    const found = yield* findRequest(id)
    const { limit: before, product_asked = null, state } = found.value.header
    const product = said === undefined ? product_asked : said
    const isNew = text.trim() !== ""
    const body = isNew ? written(text) : found.value
    const value = { ...found.value, ...body }

    if (state === "draft") {
      const limit = wanted === undefined ? before : wanted
      const hash = requestHash(requestText(value), limit, product)
      draft = { id, text: requestText(value), limit, product, hash: shortHash(hash) }
      if (toConfirm(found.value) === hash) return alreadySo
      return toDo({
        by: controller,
        says: `Correct the request ${id}`,
        records: [{ kind: "request", id, rev: value.header.rev, value: { ...value, header: { ...value.header, limit, ...(product === product_asked ? {} : { product_asked: product }) } } }]
      })
    }
    const isSame = (!isNew || requestText(value) === requestText(found.value)) && product === product_asked
    if (!["confirmed", "taken"].includes(state) || !isSame || wanted === undefined) return yield* onlyItsLimit(id, state)
    // Taking the limit out leaves nothing to keep: the hash alone says it, and `confirm` knows it
    const isAsItWas = canonical(wanted) === canonical(before)
    const proposed = isAsItWas ? null : wanted
    const its = requestText(found.value)
    draft = { id, text: its, limit: wanted, product, hash: shortHash(isAsItWas ? requestHash(its, before, product) : limitHash(its, wanted, before)) }
    if (canonical(proposed) === canonical(found.value.header.limit_draft)) return alreadySo
    return toDo({ by: controller, says: `Propose another limit for ${id}`, records: [withHeader(found, { limit_draft: proposed })] })
  })
  return yield* carryOut(call, { kind: "request", subject: id }, judge, Effect.suspend(() => printed(draft!)))
})

export const draftRequest = Effect.fnUntraced(function*<A, E, R>(
  asked: GivenDraft & { readonly id?: DatedId | undefined },
  call: Call,
  printed: Printed<A, E, R>
) {
  yield* refuseIfNotYours(call.caller)
  yield* refuseKeys(asked.text, asked.limit?.words ?? "", asked.product ?? "")
  const { id, product, ...rest } = asked
  // Words that say nothing are none
  const given = { ...rest, product: product == null ? product : asWritten(product).trim() || null }
  if (given.product != null && !(yield* hasProduct)) return yield* noProduct("Draft it without `product`")
  if (id !== undefined) return yield* correct(id, given, call, printed)
  if (given.text.trim() === "") {
    return yield* refuse("request-text", "It does not say what is asked", "Give the whole request on standard input, with what will be seen when it is done")
  }
  return yield* draftNew(given, call, printed)
})

const confirmed = (id: DatedId, text: string, { limit, product_asked }: Request) =>
  forMessage(
    [
      text,
      ...(limit === null ? [] : [`The owner put a limit on it: «${limit.words}»`]),
      ...(product_asked == null ? [] : [`The owner asked that it goes through the product role: «${product_asked}»`])
    ].join("\n\n"),
    requestRecord.path(id)
  )

export const confirmRequest = <A, E, R>(id: DatedId, given: string, call: Call, answer: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    yield* refuseIfNotYours(call.caller)
    const judge = Effect.gen(function*() {
      const found = yield* findRequest(id)
      const { limit, limit_draft, product_asked, state } = found.value.header
      const text = requestText(found.value)
      const its = shortHash(requestHash(text, limit, product_asked))
      if (state === "draft") {
        if (given !== its) return yield* textChanged(id)
        return toDo({
          by: controller,
          says: `Confirm the request ${id}`,
          records: [withHeader(found, { state: "confirmed" })],
          message: { kind: "request.confirmed", from: controller, to: generalCto, subject: id, body: { text: confirmed(id, text, found.value.header) } }
        })
      }
      if (["confirmed", "taken"].includes(state)) {
        // Nobody is told: the limit is read again before each turn
        const put = (next: RequestLimit | null) =>
          toDo({ by: controller, says: `Change the limit of ${id}`, records: [withHeader(found, { limit: next, limit_draft: null })] })
        if (limit_draft !== null && given === shortHash(limitHash(text, limit_draft, limit))) return put(limit_draft)
        if (limit !== null && given === shortHash(limitHash(text, null, limit))) return put(null)
        if (limit_draft !== null) return yield* textChanged(id)
      }
      if (state !== "withdrawn" && given === its) return alreadySo
      return yield* onlyItsLimit(id, state)
    })
    return yield* carryOut(call, { kind: "request", subject: id }, judge, answer)
  })

const textChanged = (id: string) =>
  refuse(
    "text-changed",
    `The text or the limit of \`${id}\` is not the one of that hash`,
    `Show the owner what \`mstack inbox\` prints of it now, and confirm that hash`
  )

export const withdrawRequest = <A, E, R>(id: DatedId, call: Call, answer: Effect.Effect<A, E, R>) =>
  Effect.gen(function*() {
    yield* refuseIfNotYours(call.caller)
    const judge = Effect.gen(function*() {
      const commit = yield* (yield* Records).commit
      const found = yield* findRequest(id)
      const { items, state } = found.value.header
      if (state === "withdrawn") return alreadySo
      if (state === "done" || state === "accepted") {
        return yield* refuse("already-taken", `The request \`${id}\` is \`${state}\``, "It ended. If the owner wants it undone, draft another request")
      }
      const { message = [], records: more = [] } = (yield* withdrawFromSheet(found)) ?? {}
      return toDo({
        by: controller,
        says: `Withdraw the request ${id}`,
        records: [withHeader(found, { state: "withdrawn", limit_draft: null }), ...more],
        message: state === "taken" ? [...message, { kind: "stop", from: controller, to: generalCto, subject: id, body: { text: `The owner does not want this request any more. Drop what is left of ${items.join(", ")}.` } }] : message,
        // It can be put in a sheet at the same time
        read: { commit, kinds: ["product-ask"] }
      })
    })
    return yield* carryOut(call, { kind: "request", subject: id }, judge, answer)
  })

/** After trying what is finished: it holds, or it goes back to the general CTO. */
export const judgeRequest = <A, E, R>(
  given: { readonly id: DatedId; readonly tried?: string | undefined; readonly holds: boolean },
  call: Call,
  answer: Effect.Effect<A, E, R>
) =>
  Effect.gen(function*() {
    yield* refuseIfNotYours(call.caller)
    const { holds, id } = given
    const tried = asWritten(given.tried ?? "").trim() || null
    yield* refuseKeys(tried ?? "")
    const judge = Effect.gen(function*() {
      const found = yield* findRequest(id)
      const { state, tried: before } = found.value.header
      if (state === (holds ? "accepted" : "taken") && before === tried) return alreadySo
      if (state !== "done") {
        return yield* refuse("not-done", `The request \`${id}\` is \`${state}\``, "Wait until the general CTO says that it is finished: it comes in `mstack inbox`")
      }
      return toDo({
        by: controller,
        says: `${holds ? "Accept" : "Return"} the request ${id}`,
        records: [withHeader(found, holds ? { state: "accepted", tried } : { state: "taken", tried, evidence: null })],
        ...(holds
          ? { event: { actor: controller, kind: "request.accepted", subject: id, data: { request: id } } }
          : {
            message: {
              kind: "request.returned",
              from: controller,
              to: generalCto,
              subject: id,
              body: { text: forMessage(tried ?? "It does not hold", requestRecord.path(id)) }
            }
          }),
        closes: id
      })
    })
    return yield* carryOut(call, { kind: "request", subject: id }, judge, answer)
  })

// ---------------------------------------------------------------- the general CTO

export const finishRequest = Effect.fnUntraced(function*(id: DatedId, lines: ReadonlyArray<string>, call: Call) {
  yield* refuseKeys(...lines)
  const judge = Effect.gen(function*() {
    const found = yield* findRequest(id)
    const { evidence: before, items, state } = found.value.header
    if (state === "done" && (before ?? []).join("\n") === lines.join("\n")) return alreadySo
    if (state !== "taken") {
      return yield* refuse("not-taken", `The request \`${id}\` is \`${state}\``, state === "confirmed" ? "Take it first, with its items: `request take`" : "Only one that was taken is finished")
    }
    const records = yield* Records
    const open = yield* Effect.filter(items, (one) => Effect.map(records.find("backlog", one), (item) => item?.value.header.state !== "done"))
    if (items.length === 0 || open.length > 0) {
      return yield* refuse(
        "items-not-done",
        items.length === 0 ? `\`${id}\` has no item` : `These items are not done: ${open.join(", ")}`,
        "Finish them. If one was dropped, call `request take` again with the ones that do its part"
      )
    }
    const path = requestRecord.path(id)
    const fits = lines.join("\n").length < (yield* settings).kept.evidence_characters
    return toDo({
      by: generalCto,
      says: `Finish the request ${id}`,
      records: [withHeader(found, { state: "done", evidence: Arr.isReadonlyArrayNonEmpty(lines) ? lines : null, tried: null })],
      message: {
        kind: "request.done",
        from: generalCto,
        to: controller,
        subject: id,
        body: { evidence: fits ? lines : [`The ${lines.length} lines are in \`${path}\``] }
      }
    })
  })
  return yield* carryOut(call, { kind: "request", subject: id }, judge, Effect.succeed({ id, state: "done", evidence: lines }))
})
