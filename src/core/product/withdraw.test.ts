import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import record from "../../programs/record.ts"
import { one, owedOf } from "../architectures/fixtures/programs.ts"
import { finishIntent } from "../owner/index.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { cto, itemFile, refusal } from "../stages/fixtures/team.ts"
import { dieIn, enterAfterLook, enterBeforeWrite, openIntents } from "./fixtures/died.ts"
import {
  answers, asksFor, asksSheet, closes, closesSheet, headerOf, isShown, layerTalk, replies, sends, sentOf, takes, valueOf, withdraws
} from "./fixtures/talk.ts"
import { productOf } from "./now.ts"

// A request that the owner takes out of a sheet that is being talked over.

const test = (name: string, body: Effect.Effect<unknown, unknown, any>, files: Readonly<Record<string, string>> = {}) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTalk(files) as any)) as Effect.Effect<unknown>, 30_000)

const cenas = asksFor("Quiero armar las cenas de la semana.")
const desayunos = asksFor("Quiero sumar los desayunos de la semana.")
const joins = (its: string) => sends(its, "otra")
const closedMessages = Effect.map(sentOf("product.closed"), (all) => all.map(({ subject, text }) => ({ subject, outcome: /outcome: (\w+)/.exec(text)![1] })))
const rounds = Effect.map(Effect.flatMap(Records, (records) => records.list("product-round")), (all) => all.length)

describe("a request that is withdrawn from a sheet", () => {
  test("with another one there: the other one stays, the role takes it out, and only the other one gets the close", Effect.gen(function*() {
    const [one, two] = [yield* cenas, yield* desayunos]
    const id = yield* sends(one)
    yield* joins(two)
    yield* answers(id)
    expect(yield* withdraws(two)).toMatchObject({ state: "withdrawn" })
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "asked", requests: [one] })
    expect(under(yield* valueOf("product-ask", id), "Qué se pide")).toContain(`withdrew request \`${two}\``)
    expect((yield* sentOf("product.asked")).at(-1)).toMatchObject({ to: productOf(id), subject: id, text: expect.stringContaining(two) })
    expect(yield* owedOf("product")).toHaveLength(1)
    yield* answers(id, { text: "Salen los desayunos" })
    yield* closes(id, yield* isShown, "Sí")
    expect(yield* closedMessages).toEqual([{ subject: one, outcome: "closed" }])
    // Again it says the same, and moves nothing
    yield* withdraws(two)
    expect(yield* rounds).toBe(0)
  }))

  test("the only one, of a sheet that was never closed: the ask is dropped, and the draft stays for the next one", Effect.gen(function*() {
    const one = yield* cenas
    const id = yield* sends(one)
    yield* answers(id)
    yield* replies(id, "Quiero $80 en el menú.")
    yield* withdraws(one)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "dropped", requests: [], closed: null })
    expect(yield* headerOf("product")).toMatchObject({ state: "draft", closed: null })
    expect(yield* rounds).toBe(0)
    expect(yield* owedOf("product")).toEqual([])
    expect(yield* closedMessages).toEqual([{ subject: id, outcome: "dropped" }])
    // It stops the turn that is running
    expect(yield* (yield* Store).rows("outbox", { kind: "product.replied", wakes: "stops" })).toMatchObject([{ address: productOf(id), subject: id }])
    expect(yield* refusal(answers(id))).toBe("ask-over")
    expect(yield* refusal(closes(id, undefined))).toBe("sheet-closed")
    expect(yield* refusal(replies(id, "Falta algo"))).toBe("sheet-closed")

    const next = yield* sends(yield* desayunos, "desayunos")
    expect(yield* sentOf("product.asked")).toHaveLength(2)
    yield* answers(next)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ replies: [{ words: "Quiero $80 en el menú." }] })
    expect(yield* headerOf("product-ask", next)).toMatchObject({ state: "answered" })
  }))

  test("the only one, before anybody answered: no session owes it", Effect.gen(function*() {
    const one = yield* cenas
    const id = yield* sends(one)
    yield* withdraws(one)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "dropped" })
    expect(yield* owedOf("product")).toEqual([])
  }))

  test("the only one, of a sheet that was closed and nobody touched: it is closed again as it was", Effect.gen(function*() {
    yield* closesSheet(yield* cenas)
    const before = yield* headerOf("product")
    const two = yield* desayunos
    const id = yield* joins(two)
    expect((yield* headerOf("product")).state).toBe("draft")
    yield* withdraws(two)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "dropped" })
    expect(yield* headerOf("product")).toEqual({ ...before, rev: before["rev"] + 2 })
    expect((yield* closedMessages).at(-1)).toEqual({ subject: id, outcome: "dropped" })
  }))

  for (const [how, moves] of [["the role answered", (id: string) => answers(id)], ["the owner said something", (id: string) => replies(id, "Y las ferias")]] as const) {
    test(`the only one, of a sheet that was closed, after ${how}: the role takes it out, and the owner closes it`, Effect.gen(function*() {
      yield* closesSheet(yield* cenas)
      const two = yield* desayunos
      const id = yield* joins(two)
      yield* moves(id)
      yield* withdraws(two)
      expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "asked", requests: [] })
      yield* answers(id, { text: "Salen los desayunos" })
      yield* closes(id, yield* isShown)
      expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "closed", requests: [] })
      expect((yield* closedMessages).at(-1)).toEqual({ subject: id, outcome: "closed" })
    }))
  }

  test("after the sheet was closed for it: nothing changes there", Effect.gen(function*() {
    const one = yield* cenas
    yield* closesSheet(one)
    const before = yield* headerOf("product")
    yield* withdraws(one)
    expect(yield* headerOf("product")).toEqual(before)
    expect(yield* rounds).toBe(0)
  }))

  test("while another one is being put in it: none of the two is lost", Effect.gen(function*() {
    const [one, two] = [yield* cenas, yield* desayunos]
    const id = yield* sends(one)
    yield* Effect.all([withdraws(one), asksSheet(two, "otra")], { concurrency: "unbounded" })
    const all = yield* (yield* Records).list("product-ask")
    const open = all.filter(({ value: { header: { state } } }) => state === "asked")
    expect(open.map(({ value: { header: { requests } } }) => requests)).toEqual([[two]])
    // Together in the one that was there, or the first one was dropped and the second one has its own
    expect(all.map(({ id }) => id)).toContain(id)
  }))
})

describe("a withdrawal and a `product ask` of the same request", () => {
  test("the ask enters after the withdrawal looked: the sheet does not stay with it", Effect.gen(function*() {
    const one = yield* cenas
    expect(yield* enterAfterLook("product-ask", joins(one), withdraws(one))).toMatchObject({ state: "withdrawn" })
    const [ask, ...others] = yield* (yield* Records).list("product-ask")
    expect(others).toEqual([])
    expect(ask!.value.header).toMatchObject({ state: "dropped", requests: [] })
  }))

  test("the withdrawal enters after the ask looked: nothing is asked for it", Effect.gen(function*() {
    const one = yield* cenas
    expect(yield* refusal(enterAfterLook("product-ask", withdraws(one), joins(one)))).toBe("not-confirmed")
    expect((yield* headerOf("request", one)).state).toBe("withdrawn")
    expect(yield* (yield* Records).list("product-ask")).toEqual([])
    expect(yield* sentOf("product.asked")).toEqual([])
  }))

  test("each one that enters when the intent of the other is there goes after it", Effect.gen(function*() {
    const [one, two] = [yield* cenas, yield* desayunos]
    expect(yield* enterBeforeWrite(Effect.flip(joins(one)), withdraws(one))).toMatchObject({ state: "withdrawn" })
    expect(yield* (yield* Records).list("product-ask")).toEqual([])
    const id = yield* enterBeforeWrite(withdraws(two), joins(two))
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "dropped", requests: [] })
    expect(yield* openIntents).toEqual([])
  }))
})

describe("what waited for a sheet", () => {
  const blocked = itemFile({ state: "blocked", blocked_by: "product/2026-12-23-cenas" })
  test("is a duty until it is open again, and the close names it", Effect.gen(function*() {
    const id = yield* sends(yield* cenas)
    expect(yield* owedOf("apply-answer")).toEqual([])
    yield* answers(id)
    yield* closes(id, yield* isShown, "Sí")
    expect((yield* sentOf("product.closed"))[0]!.text).toContain("WEB-001")
    expect(yield* owedOf("apply-answer")).toMatchObject([{ address: "general-cto", subject: productOf(id), waits_for: null }])
    const records = yield* Records
    const item = yield* records.get("backlog", "WEB-001")
    yield* records.write({
      records: [{ kind: "backlog", id: item.id, rev: item.value.header.rev, value: { ...item.value, header: { ...item.value.header, state: "open", blocked_by: null } } }],
      message: "Open it",
      by: "general-cto" as never
    })
    expect(yield* owedOf("apply-answer")).toEqual([])
  }), blocked)

  test("and also when it was dropped", Effect.gen(function*() {
    const one = yield* cenas
    const id = yield* sends(one)
    yield* withdraws(one)
    expect(yield* owedOf("apply-answer")).toMatchObject([{ address: "general-cto", subject: productOf(id) }])
    expect((yield* sentOf("product.closed"))[0]!.text).toContain("WEB-001")
  }), blocked)
})

describe("a withdrawal that died in the middle", () => {
  for (const records of [false, true]) {
    test(`is finished at the next start, once, ${records ? "after" : "before"} its records`, Effect.gen(function*() {
      const one = yield* cenas
      const id = yield* sends(one)
      const left = yield* dieIn(records, withdraws(one), "request")
      expect([yield* finishIntent(left), yield* finishIntent(left)]).toEqual([true, true])
      expect(yield* openIntents).toEqual([])
      expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "dropped" })
      expect((yield* headerOf("request", one)).state).toBe("withdrawn")
      expect(yield* sentOf("product.closed")).toHaveLength(1)
      expect(yield* sentOf("product.replied")).toHaveLength(1)
      yield* withdraws(one)
      expect(yield* sentOf("product.closed")).toHaveLength(1)
    }))
  }
})

describe("one that died, and another one that comes before the next start", () => {
  const said = "mis palabras"
  const inTwo = Effect.gen(function*() {
    const [one, two] = [yield* cenas, yield* desayunos]
    const id = yield* sends(one)
    yield* joins(two)
    yield* answers(id)
    return { id, one, two }
  })
  const talk = Effect.flatMap(Store, (store) => Effect.map(
    store.rows("event", { kind: { in: ["product.asked", "product.replied"] } }, { order: ["seq"] }),
    (rows) => rows.map(({ kind }) => kind)
  ))
  /** The start finds nothing to do, and does nothing twice. */
  const isWhole = Effect.fnUntraced(function*(left: Parameters<typeof finishIntent>[0], id: string, one: string) {
    expect(yield* openIntents).toEqual([])
    const [before, sent] = [yield* talk, yield* sentOf("product.replied")]
    yield* finishIntent(left)
    expect(yield* talk).toEqual(before)
    expect(yield* sentOf("product.replied")).toEqual(sent)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "asked", requests: [one] })
  })

  for (const records of [false, true]) {
    const where = records ? "after" : "before"
    test(`a withdrawal, ${where} its records, and then a reply: both are there`, Effect.gen(function*() {
      const { id, one, two } = yield* inTwo
      const left = yield* dieIn(records, withdraws(two), "request")
      yield* replies(id, said)
      expect((yield* headerOf("request", two)).state).toBe("withdrawn")
      expect(yield* talk).toEqual(["product.asked", "product.asked", "product.asked", "product.replied"])
      expect(yield* sentOf("product.replied")).toMatchObject([{ text: expect.stringContaining(said) }])
      yield* isWhole(left, id, one)
    }))

    test(`a reply, ${where} its records, and then a withdrawal: both are there`, Effect.gen(function*() {
      const { id, one, two } = yield* inTwo
      const left = yield* dieIn(records, replies(id, said))
      yield* withdraws(two)
      expect(yield* talk).toEqual(["product.asked", "product.asked", "product.replied", "product.asked"])
      expect(yield* sentOf("product.replied")).toMatchObject([{ text: expect.stringContaining(said) }])
      yield* isWhole(left, id, one)
    }))

    test(`a withdrawal of one that has no sheet yet, ${where} its records, and then the ask of another one`, Effect.gen(function*() {
      const [one, two] = [yield* cenas, yield* desayunos]
      yield* dieIn(records, withdraws(two), "request")
      const id = yield* sends(one)
      expect((yield* headerOf("request", two)).state).toBe("withdrawn")
      expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "asked", requests: [one] })
      expect(yield* openIntents).toEqual([])
    }))

    test(`an ask, ${where} its records, and then a withdrawal of its request`, Effect.gen(function*() {
      const one = yield* cenas
      yield* dieIn(records, asksSheet(one))
      yield* withdraws(one)
      expect((yield* (yield* Records).list("product-ask")).map(({ value }) => value.header)).toMatchObject([{ state: "dropped", requests: [] }])
      expect(yield* openIntents).toEqual([])
    }))
  }

  test("`request take`, and then `record put` of its item or of the milestones", Effect.gen(function*() {
    const its = yield* cenas
    const records = yield* Records
    const puts = Effect.fnUntraced(function*(kind: "backlog" | "milestones", id: string) {
      const { text, value } = yield* records.get(kind, id)
      return yield* one(cto, record, "put", { kind, ...(id === "" ? {} : { id }), rev: value.header.rev, record: text })
    })
    yield* dieIn(false, takes(its, { items: ["WEB-001"] }), "request")
    yield* puts("milestones", "")
    expect(yield* headerOf("request", its)).toMatchObject({ state: "taken", items: ["WEB-001"] })
    yield* dieIn(false, takes(its, { items: ["WEB-002"] }), "request")
    // It moved with what was left, so whoever writes it reads it again
    expect(yield* refusal(puts("backlog", "WEB-002"))).toBe("other-rev")
    expect(yield* headerOf("request", its)).toMatchObject({ items: ["WEB-001", "WEB-002"] })
    expect((yield* headerOf("backlog", "WEB-002"))["request"]).toBe(its)
    expect(yield* openIntents).toEqual([])
  }), { ...itemFile(), ...itemFile({ id: "WEB-002" }) })

  test("one that was only slow does not say it twice, when the other one ended it and went on", Effect.gen(function*() {
    const { id, two } = yield* inTwo
    expect(yield* enterBeforeWrite(withdraws(two), replies(id, said))).toMatchObject({ id })
    expect(yield* talk).toEqual(["product.asked", "product.asked", "product.replied", "product.asked"])
    expect(yield* sentOf("product.replied")).toMatchObject([{ text: expect.stringContaining(said) }])
  }))
})
