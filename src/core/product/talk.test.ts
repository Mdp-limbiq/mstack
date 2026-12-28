import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { RecordFiles } from "../../../test/support/records.ts"
import askOwner from "../../programs/ask-owner.ts"
import inbox from "../../programs/inbox.ts"
import product from "../../programs/product.ts"
import progress from "../../programs/progress.ts"
import { one, owedOf } from "../architectures/fixtures/programs.ts"
import { openSheet } from "./route.ts"
import { finishIntent } from "../owner/index.ts"
import { printBody } from "../schema/body.ts"
import { Uuid } from "../schema/ids.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { cto, itemFile, refusal } from "../stages/fixtures/team.ts"
import { dieIn, enterBeforeWrite, openIntents } from "./fixtures/died.ts"
import {
  answers, asksFor, asksSheet, chat, chatReads, chats, closes, closesSheet, headerOf, isShown, layerTalk, replies, sends, sentOf, sheet, sheetIn, signals, valueOf, withdraws
} from "./fixtures/talk.ts"
import { productOf } from "./now.ts"

// The owner and the product role talk a sheet through, from the request to the close.

const test = (name: string, body: Effect.Effect<unknown, unknown, any>, files: Readonly<Record<string, string>> = {}) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTalk(files) as any)) as Effect.Effect<unknown>, 30_000)

const cenas = "Quiero armar las cenas de la semana para 6 personas con $80."
const wordsOf = (id: string) => Effect.map(headerOf("product-ask", id), ({ replies }) => replies.map(({ words }: { words: string }) => words))
const line = Effect.map(chat(progress, "only"), (now) => now.line as string)

describe("the talk", () => {
  test("three replies keep the owner's words whole, and each wakes one session. Only the owner's words close it", Effect.gen(function*() {
    const its = yield* asksFor(cenas)
    const id = yield* sends(its)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ for: "sheet", state: "asked", asked_by: "general-cto", requests: [its], milestone: null, closed: null })
    expect(under(yield* valueOf("request", its), "Pedido")).toBe(cenas)
    expect(yield* sentOf("product.asked")).toMatchObject([{ to: productOf(id), subject: id }])

    const said = ["La A. Y $80 es lo que suelo gastar, `no` $8.", "Faltan los mercados:\n\n## Mercados\n\n- Central\n- $80 cada uno", "¿Y si \"cocino\" 'por partes'? $(date) \\n %s"]
    for (const [at, words] of said.entries()) {
      expect(yield* answers(id)).toEqual({ id, state: "answered", to: "controller" })
      expect(yield* owedOf("product")).toEqual([])
      const shown = yield* sheetIn
      expect(shown).toMatchObject({ next: expect.stringMatching(new RegExp(`^mstack product reply ${id}, or mstack product close ${id} --text \\w+$`)) })
      expect(shown.text).toBe(sheet.text)
      yield* isShown
      expect(yield* replies(id, words)).toMatchObject({ id })
      expect(yield* wordsOf(id)).toEqual(said.slice(0, at + 1))
      expect((yield* sentOf("product.replied"))).toHaveLength(at + 1)
      expect((yield* sentOf("product.replied")).at(-1)).toMatchObject({ to: productOf(id), subject: id })
      expect(yield* owedOf("product")).toMatchObject([{ address: productOf(id), waits_for: null }])
      // Its text is about to change
      expect(yield* sheetIn).toBeUndefined()
      expect((yield* headerOf("product-ask", id)).state).toBe("asked")
    }
    const body = "\n  ¿Cuál es tu mercado?  \n\n## Mercados\n\n- Central\n\n"
    yield* answers(id, { text: body })
    expect(yield* headerOf("product")).toMatchObject({ state: "draft", closed: null })
    const shown = yield* sheetIn
    expect(shown.text).toBe(body)
    const text = yield* isShown
    const words = "Sí, de acuerdo: $80 así.\n\n## Mercados\n  Tal cual.  "
    expect(yield* closes(id, text, words)).toMatchObject({ id, state: "closed" })
    const decision = { by: "controller", words, at: expect.any(String) }
    expect(yield* headerOf("product")).toMatchObject({ state: "closed", closed: decision })
    expect(printBody(yield* valueOf("product"))).toBe(shown.text)
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "closed", closed: { ...decision, text: shown.text } })
    expect((yield* RecordFiles).commits.at(-1)).toMatchObject({ by: "controller", paths: [`product/asks/${id}.md`, "product.md"] })
    const [closed, ...more] = yield* sentOf("product.closed")
    expect(more).toEqual([])
    expect(closed).toMatchObject({ to: "general-cto", subject: its })
    expect(closed!.text).toContain("Sí, de acuerdo: $80 así.")
    expect(yield* openIntents).toEqual([])
  }))

  test("a later draft cannot change the closed text or its attribution", Effect.gen(function*() {
    const id = yield* closesSheet(yield* asksFor(cenas))
    const before = (yield* headerOf("product-ask", id)).closed
    expect(before).toMatchObject({ by: "controller", words: "Sí, así. Empecemos por las fuentes.", text: sheet.text })
    const next = yield* sends(yield* asksFor("Otra cosa."))
    yield* answers(next, { text: "Otro texto." })
    expect((yield* headerOf("product-ask", id)).closed).toEqual(before)
  }))

  test("two simultaneous replies are both recorded and wake one address", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    const { rev } = yield* headerOf("product-ask", id)
    yield* Effect.all([replies(id, "Faltan los mercados"), replies(id, "Y las ferias")], { concurrency: "unbounded" })
    expect((yield* wordsOf(id)).toSorted()).toEqual(["Faltan los mercados", "Y las ferias"])
    expect(yield* headerOf("product-ask", id)).toMatchObject({ rev: rev + 2, state: "asked" })
    expect(yield* sentOf("product.replied")).toHaveLength(2)
    expect(yield* owedOf("product")).toMatchObject([{ address: productOf(id) }])
    yield* answers(id)
    expect(yield* owedOf("product")).toEqual([])
  }))

  test("a reply while the answer is being written leaves another duty", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    expect(yield* enterBeforeWrite(replies(id, "Y las ferias"), answers(id))).toMatchObject({ state: "answered" })
    expect(printBody(yield* valueOf("product"))).toBe(sheet.text)
    expect(yield* wordsOf(id)).toEqual(["Y las ferias"])
    expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "asked" })
    expect(yield* owedOf("product")).toHaveLength(1)
  }))

  test("the same words give the same reply while nobody answered it, and another one after", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    expect(yield* replies(id, "Faltan los mercados\n")).toMatchObject({ id })
    const { commits } = yield* RecordFiles
    const many = commits.length
    expect(yield* replies(id, "Faltan los mercados")).toMatchObject({ id })
    expect(commits).toHaveLength(many)
    expect(yield* sentOf("product.replied")).toHaveLength(1)
    yield* answers(id)
    expect(yield* replies(id, "Faltan los mercados", { understood: "Los mismos de antes" })).toMatchObject({ id })
    expect((yield* headerOf("product-ask", id)).replies.at(-1)).toMatchObject({ understood: "Los mismos de antes" })
    expect(yield* sentOf("product.replied")).toHaveLength(2)
  }))

  test("a call that is repeated with its id says the same and is done once", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    const as = { requestId: Uuid.make("00000000-0000-4000-8000-000000000001") }
    const first = yield* replies(id, "Faltan los mercados", {}, as)
    expect(yield* replies(id, "Faltan los mercados", {}, as)).toEqual(first)
    yield* answers(id)
    const text = yield* isShown
    const again = { requestId: Uuid.make("00000000-0000-4000-8000-000000000002") }
    const closed = yield* closes(id, text, "Sí", {}, again)
    expect(yield* closes(id, text, "Sí", {}, again)).toEqual(closed)
    // And with no id, the same words
    expect(yield* closes(id, text, "Sí")).toMatchObject({ state: "closed" })
    expect(yield* sentOf("product.closed")).toHaveLength(1)
  }))
})

describe("a sheet that was closed", () => {
  test("is a draft again when another request asks for it, and a second one joins", Effect.gen(function*() {
    yield* closesSheet(yield* asksFor(cenas))
    const before = yield* headerOf("product")
    const desayunos = yield* asksFor("Quiero sumar los desayunos de la semana.")
    const id = yield* sends(desayunos, "desayunos")
    // The text that the owner closed is there until the role answers
    expect(yield* headerOf("product")).toMatchObject({ state: "draft", closed: before["closed"], ask: before["ask"] })

    const alergias = yield* asksFor("Quiero marcar alergias.")
    expect(yield* asksSheet(alergias, "alergias", {}, "Las alergias también")).toMatchObject({ id, state: "asked" })
    expect((yield* headerOf("product-ask", id)).requests).toEqual([desayunos, alergias])
    expect(under(yield* valueOf("product-ask", id), "Qué se pide")).toContain("Las alergias también")
    // Asked again it says the same, and writes nothing
    const { commits } = yield* RecordFiles
    const many = commits.length
    expect(yield* asksSheet(alergias, "alergias")).toMatchObject({ id })
    expect(commits).toHaveLength(many)

    yield* answers(id)
    yield* closes(id, yield* isShown)
    expect((yield* sentOf("product.closed")).slice(1).map(({ subject }) => subject)).toEqual([desayunos, alergias])
  }))

  test("two that ask for it at once are in one ask", Effect.gen(function*() {
    const [one, two] = [yield* asksFor(cenas), yield* asksFor("Quiero sumar los desayunos de la semana.")]
    const all = yield* Effect.all([asksSheet(one!, "cenas"), asksSheet(two!, "desayunos")], { concurrency: "unbounded" })
    expect(all[0].id).toBe(all[1].id)
    expect((yield* headerOf("product-ask", all[0].id)).requests.toSorted()).toEqual([one, two].toSorted())
    expect(yield* sentOf("product.asked")).toHaveLength(2)
  }))

  test("a name that was used gets a number", Effect.gen(function*() {
    const first = yield* closesSheet(yield* asksFor(cenas), "cenas")
    const second = yield* sends(yield* asksFor("Quiero sumar desayunos."), "cenas")
    expect(second).toBe(`${first}-2`)
  }))
})

describe("`product ask` refuses a sheet", () => {
  test("no-such-request and not-confirmed", Effect.gen(function*() {
    expect(yield* refusal(asksSheet("2026-12-23-nada"))).toBe("no-such-request")
    const its = yield* asksFor(cenas)
    yield* withdraws(its)
    expect(yield* refusal(asksSheet(its))).toBe("not-confirmed")
  }))

  test("record-headings-in-text, and nothing is left halfway", Effect.gen(function*() {
    const its = yield* asksFor(cenas)
    expect(yield* refusal(asksSheet(its, "cenas", {}, "Mira:\n```\nconst a = 1"))).toBe("record-headings-in-text")
    expect(yield* (yield* Records).list("product-ask")).toEqual([])
    expect(yield* openIntents).toEqual([])
  }))
})

describe("a program that died in the middle", () => {
  for (const records of [false, true]) {
    test(`is finished at the next start, once, ${records ? "after" : "before"} its records`, Effect.gen(function*() {
      const its = yield* asksFor(cenas)
      const finished = Effect.fnUntraced(function*(run: Effect.Effect<unknown, unknown, any>) {
        const left = yield* dieIn(records, run)
        expect([yield* finishIntent(left), yield* finishIntent(left)]).toEqual([true, true])
        expect(yield* openIntents).toEqual([])
        yield* pass("1 minute")
      })
      yield* finished(asksSheet(its))
      const [{ id }] = (yield* (yield* Records).list("product-ask")) as unknown as [{ id: string }]
      expect(yield* sentOf("product.asked")).toHaveLength(1)
      expect(yield* asksSheet(its)).toMatchObject({ id })

      yield* finished(replies(id, "Quiero $80"))
      expect(yield* sentOf("product.replied")).toHaveLength(1)
      expect(yield* wordsOf(id)).toEqual(["Quiero $80"])
      expect(yield* replies(id, "Quiero $80")).toMatchObject({ id })

      yield* answers(id)
      const text = yield* isShown
      yield* finished(closes(id, text, "Sí"))
      expect(yield* headerOf("product")).toMatchObject({ state: "closed", closed: { by: "controller", words: "Sí" } })
      expect(yield* headerOf("product-ask", id)).toMatchObject({ state: "closed", closed: { by: "controller", words: "Sí", text: sheet.text } })
      expect(yield* sentOf("product.closed")).toHaveLength(1)
      expect(yield* closes(id, text, "Sí")).toMatchObject({ state: "closed" })
      expect(yield* (yield* Store).rows("event", { kind: "product.closed" })).toHaveLength(1)
    }))
  }
})

describe("what the owner reads", () => {
  test("the line of progress says what waits for the sheet, and the sheet waits for the owner while they have the turn", Effect.gen(function*() {
    const its = yield* asksFor(cenas)
    expect(yield* line).toContain("En marcha: 1 (")
    const id = yield* sends(its)
    expect(yield* line).toMatch(/En marcha: 0 · .*Espera por ti: 0 · Quiero armar las cenas de la semana.*: pasa primero por el PM/)
    yield* asksSheet(yield* asksFor("Quiero sumar los desayunos de la semana."), "desayunos")
    expect(yield* line).toMatch(/ y .*: pasan primero por el PM/)
    yield* answers(id)
    expect(yield* line).toContain("Espera por ti: 1 (la ficha del producto)")
    yield* isShown
    // Seen is not answered
    expect(yield* line).toContain("Espera por ti: 1 (la ficha del producto)")
    const text = /--text (\w+)/.exec((yield* sheetIn).next)![1]!
    yield* closes(id, text, "Sí")
    expect(yield* line).toContain("Espera por ti: 0")
    expect(yield* line).toMatch(/En marcha: 2 \(Quiero armar/)
  }))

  test("the sheet comes whole, and each answer is shown again", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    yield* answers(id, { text: "Entran los mercados\n" })
    const first = yield* sheetIn
    expect(first.text).toBe("Entran los mercados\n")
    expect(first.mark).toMatch(new RegExp(`^product/${id}@`))
    yield* isShown
    yield* replies(id, "¿Algo más?")
    yield* answers(id, { text: "Entran los mercados\n" })
    const second = yield* sheetIn
    expect(second.mark).not.toBe(first.mark)
    expect(yield* refusal(chat(inbox, "only", { shown: first.mark }))).toBe("text-changed")
    expect(yield* chatReads(product, "reply", { id, words: "Faltan las ferias" })).toMatch(/the reply is with the product role\n$/)
  }))

  test("the controller owes to show it, once", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    yield* answers(id)
    expect(yield* owedOf("show")).toMatchObject([{ address: "controller", subject: id }])
    yield* isShown
    expect(yield* owedOf("show")).toEqual([])
  }))

  test("comes after a decision, wakes the chat once for each answer, and for nothing while the role has the turn", Effect.gen(function*() {
    const id = yield* sends(yield* asksFor(cenas))
    yield* one(cto, askOwner, "only", {
      kind: "product", question: "¿Qué comida va primero?", case: "Ana cocina de noche.",
      options: [{ key: "A", text: "Cenas", cost: "nada", recommended: true }, { key: "B", text: "Almuerzos", cost: "nada" }]
    })
    expect(yield* signals).toEqual([])
    yield* answers(id)
    expect((yield* chats(inbox, "only")).map((its) => its.class)).toEqual(["decision", "product"])
    expect(yield* signals).toEqual([{ mark: (yield* sheetIn).mark, wakes: true }])
    yield* replies(id, "Falta algo")
    expect(yield* signals).toEqual([])
  }))

  test("a product sheet stays open until the owner closes it", Effect.gen(function*() {
    const records = yield* Records
    const facts = Effect.gen(function*() {
      const started = (yield* records.get("project")).value.header.started_on !== undefined
      return { started, open: openSheet(yield* records.list("product-ask")) !== undefined }
    })
    expect(yield* facts).toEqual({ started: true, open: false })
    const id = yield* sends(yield* asksFor(cenas))
    expect(yield* facts).toEqual({ started: true, open: true })
    yield* answers(id)
    expect(yield* facts).toEqual({ started: true, open: true })
    yield* closes(id, yield* isShown, "Sí")
    expect(yield* facts).toEqual({ started: true, open: false })
  }))
})
