import { describe, expect, it } from "@effect/vitest"
import { Effect, Result } from "effect"
import { pass } from "../../../test/support/clock.ts"
import { startingRecords } from "../../../test/support/world.ts"
import product from "../../programs/product.ts"
import research from "../../programs/research.ts"
import { one, owed, owedOf, owes } from "../architectures/fixtures/programs.ts"
import { architectOf } from "../architectures/messages.ts"
import { finishIntent } from "../owner/index.ts"
import { researcherOf } from "../questions/messages.ts"
import { Address } from "../schema/address.ts"
import { dutyMessageId } from "../schema/duties.ts"
import { Uuid } from "../schema/ids.ts"
import type { DatedId } from "../schema/ids.ts"
import { longestBody } from "../schema/messages.ts"
import { under } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { cto, layerTeam, news, refusal } from "../stages/fixtures/team.ts"
import type { Asked } from "../stages/fixtures/team.ts"
import { dieIn, openIntents } from "./fixtures/died.ts"
import { askFile, roundFile, sheetFile } from "./fixtures/files.ts"
import { factsOf, wakesProduct } from "./messages.ts"
import { productOf } from "./now.ts"

const web = Address.make("line-cto/web")
const started = startingRecords({ lines: ["web", "core"], started_on: "2.0" })
const withSheet = { ...started, ...sheetFile() }

const asks = (given: object = {}, by = cto, asked: Asked = {}) =>
  one(by, product, "ask", { slug: "menu", for: "question", what: "¿Qué tiene que poder hacer Ana en el menú?", ...given }, asked)
const answers = (id: string, given: Readonly<Record<string, unknown>> = { answer: "Ver qué cocina cada noche para 6 personas." }, asked: Asked = {}) =>
  one(productOf(id), product, "answer", given, { ...asked, filled: { id, ...asked.filled } })
const askOf = (id: string) => Effect.flatMap(Records, (records) => records.get("product-ask", id))
const idsOf = Effect.map(Effect.flatMap(Records, (records) => records.list("product-ask")), (all) => all.map(({ id }) => id))
/** What it ended with, when no rule refused it. */
const endOf = <A, E, R>(run: Effect.Effect<A, E, R>) =>
  Effect.map(Effect.result(run), (ended) => Result.isSuccess(ended) ? { did: ended.success } : ended.failure as { readonly _tag: string; readonly says: string })

const test = (name: string, files: Readonly<Record<string, string>>, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTeam({ records: { files } }) as any)) as Effect.Effect<unknown>, 30_000)

describe("a question to the product role", () => {
  test("is a record, a message that wakes it and a duty, and its answer wakes who asked", withSheet, Effect.gen(function*() {
    const asked = yield* asks({}, web)
    const { id } = asked
    expect(asked).toEqual({ id: "2026-12-23-menu", for: "question", state: "asked" })
    expect((yield* askOf(id)).value.header).toMatchObject({ rev: 1, for: "question", state: "asked", asked_by: web, requests: [], milestone: null, closed: null })
    const [sent, ...more] = yield* news(id)
    expect(more).toEqual([])
    expect(sent).toMatchObject({ kind: "product.asked", from: web, to: `product/${id}`, wakes: "yes", body: { for: "question", what: "¿Qué tiene que poder hacer Ana en el menú?" } })
    expect(yield* owedOf("product")).toMatchObject([{ address: `product/${id}`, subject: id, class: 6, says: `the answer to \`${id}\`: give it with \`product_answer\`` }])

    yield* pass("1 minute")
    expect(yield* answers(id)).toEqual({ id, state: "answered", to: web })
    expect(under((yield* askOf(id)).value, "Respuesta")).toBe("Ver qué cocina cada noche para 6 personas.")
    expect(yield* news(id)).toMatchObject([{ kind: "product.answered", from: `product/${id}`, to: web, wakes: "yes", body: { answer: "Ver qué cocina cada noche para 6 personas." } }])
    expect(yield* owes("product")).toEqual([])
    expect(yield* openIntents).toEqual([])
  }))

  test("three at once are three asks, each with its address", withSheet, Effect.gen(function*() {
    const all = yield* Effect.all(["menu", "porciones", "recetas"].map((slug) => asks({ slug, what: `¿Y ${slug}?` })), { concurrency: "unbounded" })
    const ids = all.map(({ id }) => id as string)
    expect(new Set(ids).size).toBe(3)
    expect((yield* owes("product")).toSorted()).toEqual(ids.map((id) => `product/${id}: ${id}`).toSorted())
  }))

  test("asked again is the one that is there, and another one with its name has a number", withSheet, Effect.gen(function*() {
    const first = yield* asks()
    expect(yield* asks()).toEqual(first)
    expect((yield* asks({ what: "¿Qué ve primero?" })).id).toBe(`${first.id}-2`)
    // Of somebody else it is another one: the answer goes to who asked
    expect((yield* asks({}, web)).id).toBe(`${first.id}-3`)
    yield* answers(first.id)
    expect(yield* asks()).toEqual({ ...first, state: "answered" })
    expect(yield* idsOf).toHaveLength(3)
  }))

  test("two calls with the same words at the same time write it once", withSheet, Effect.gen(function*() {
    const all = yield* Effect.all([asks(), asks()], { concurrency: "unbounded" })
    expect(all[0]).toEqual(all[1])
    expect(yield* idsOf).toEqual([all[0].id])
    expect(yield* news(all[0].id)).toHaveLength(1)
  }))

  test("a call that is repeated with its id says the same and is done once", withSheet, Effect.gen(function*() {
    const requestId = Uuid.make("00000000-0000-4000-8000-000000000001")
    const first = yield* asks({}, cto, { requestId })
    expect(yield* asks({}, cto, { requestId })).toEqual(first)
    const again = Uuid.make("00000000-0000-4000-8000-000000000002")
    const answered = yield* answers(first.id, undefined, { requestId: again })
    expect(yield* answers(first.id, undefined, { requestId: again })).toEqual(answered)
    expect(yield* news(first.id)).toHaveLength(2)
  }))

  test("an architect that asked goes on when it is answered", {
    ...withSheet,
    "architecture/adr/2026-12-23-dates.md": "---\nformat: \"2.0\"\nrev: 1\nstate: drafting\nasked_by: general-cto\nitems: []\nmust_hold: []\nleft_out: nothing\nstates: \"no\"\nmodel: null\nfresh_read: null\nkind: change\npoints: []\nstage: null\nconditions: []\ncloses_door: null\ntakes_place_of: null\nlevel: 1\nsigns: []\n---\n# Dates\n"
  }, Effect.gen(function*() {
    const architect = architectOf("2026-12-23-dates" as DatedId)
    const waits = Effect.map(owedOf("pending"), ([one]) => one!.waits_for)
    expect(yield* waits).toBeNull()
    const { id } = yield* asks({}, architect)
    expect(yield* answers(id)).toMatchObject({ to: architect })
    expect(yield* waits).toBeNull()
  }))

  test("the role waits for the researchers that it asked", withSheet, Effect.gen(function*() {
    const { id } = yield* asks()
    const question = { question: "Which recipes give the servings?", known: "nothing" }
    const { id: its } = yield* one(productOf(id), research, "ask", { questions: [question] })
    expect((yield* owedOf("product"))[0]!.waits_for).toBe("reply")
    yield* one(researcherOf(its), research, "answer", { id: its, answer: "Three of them." })
    expect((yield* owedOf("product"))[0]!.waits_for).toBeNull()
  }))

  test("a text over the board's limit is cut there, and the record has it whole", withSheet, Effect.gen(function*() {
    const what = Array.from({ length: 2500 }, (_, at) => `palabra${at}`).join(" ")
    const { id } = yield* asks({ what })
    const [sent] = yield* news(id)
    expect(JSON.stringify(sent!.body).length).toBeLessThanOrEqual(longestBody)
    expect(sent!.body.what).toContain(`product/asks/${id}.md`)
    expect(under((yield* askOf(id)).value, "Qué se pide")).toBe(what)
  }))
})

describe("`product ask` refuses", () => {
  test("not-for-this-project: one that `init` of this mstack did not make", { ...startingRecords({ lines: ["web", "core"] }), ...sheetFile() }, Effect.gen(function*() {
    for (const given of [{}, { for: "sheet", request: "2026-12-23-cenas" }, { for: "trial", milestone: "m1" }]) expect(yield* refusal(asks(given))).toBe("not-for-this-project")
  }))

  test("only-general-cto, empty-field and no-key", withSheet, Effect.gen(function*() {
    const architect = architectOf("2026-12-23-dates" as DatedId)
    for (const by of [web, architect]) {
      expect(yield* refusal(asks({ for: "sheet", request: "2026-12-23-cenas" }, by))).toBe("only-general-cto")
      expect(yield* refusal(asks({ for: "trial", milestone: "m1" }, by))).toBe("only-general-cto")
    }
    expect(yield* refusal(asks({ what: " " }))).toBe("empty-field")
    expect(yield* refusal(asks({ what: `Usa ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
  }))

  test("record-headings-in-text: a block of code with no end, and nothing is left halfway", withSheet, Effect.gen(function*() {
    expect(product.contract.forms.ask.refusals).toContain(yield* refusal(asks({ what: "Mira esto:\n```\nconst a = 1" })))
    expect(yield* idsOf).toEqual([])
    expect(yield* openIntents).toEqual([])
  }))

  test("an architect can ask Product before a sheet has closed", started, Effect.gen(function*() {
    const architect = architectOf("2026-12-23-dates" as DatedId)
    const { id } = yield* asks({}, architect)
    expect(yield* owedOf("product")).toMatchObject([{ address: productOf(id), subject: id }])
    expect(yield* answers(id)).toMatchObject({ to: architect })
  }))

  test("nothing while a sheet that was closed is a draft again", { ...started, ...sheetFile({ state: "draft" }) }, Effect.gen(function*() {
    expect(yield* asks()).toMatchObject({ state: "asked" })
  }))

  test("with code 2, a key that does not go with what is asked, or that is missing", withSheet, Effect.gen(function*() {
    for (const given of [{ request: "2026-12-23-cenas" }, { milestone: "m1" }, { for: "sheet" }, { for: "trial" }, { for: "sheet", request: "2026-12-23-cenas", milestone: "m1" }]) {
      expect(yield* endOf(asks(given))).toMatchObject({ _tag: "Misused" })
    }
  }))
})

describe("`product answer` refuses", () => {
  const files = {
    ...withSheet,
    ...askFile("2026-12-23-menu", "¿Qué hace Ana?"),
    ...askFile("2026-12-23-porciones", "¿Qué porciones ve?"),
    ...askFile("2026-12-23-cenas", "La ficha", { for: "sheet", requests: ["2026-12-23-cenas"] }),
    ...askFile("2026-12-23-prototipo", "La prueba", { for: "trial", milestone: "m1" }),
    ...askFile("2026-12-22-vieja", "La prueba", { for: "trial", milestone: "m1", state: "dropped" }),
    ...askFile("2026-12-21-vieja", "La ficha", { for: "sheet", state: "closed", closed: { at: "2026-12-21T15:00:00.000Z", words: "Sí" } }),
    ...roundFile(1, "Quiero armar cenas.", { by: "request", request: "2026-12-23-cenas" })
  }
  const sheet = { text: "## El mapa\nEl menú\n" }

  test("not-your-ask: of another session, or that nobody asked", files, Effect.gen(function*() {
    expect(yield* refusal(one(productOf("2026-12-23-menu"), product, "answer", { id: "2026-12-23-porciones", answer: "Uno" }))).toBe("not-your-ask")
    expect(yield* refusal(one(productOf("2026-12-23-menu"), product, "answer", { id: "2026-12-23-cenas", ...sheet }))).toBe("not-your-ask")
    expect(yield* refusal(answers("2026-12-23-nada"))).toBe("not-your-ask")
  }))

  test("ask-over: nobody waits for it", files, Effect.gen(function*() {
    expect(yield* refusal(answers("2026-12-22-vieja"))).toBe("ask-over")
    expect(yield* refusal(answers("2026-12-21-vieja", sheet))).toBe("ask-over")
  }))

  test("empty-field and no-key", files, Effect.gen(function*() {
    const id = "2026-12-23-menu"
    expect(yield* refusal(answers(id, { answer: " " }))).toBe("empty-field")
    expect(yield* refusal(answers(id, { answer: `Usa ghp_${"a1B2".repeat(9)}` }))).toBe("no-key")
    expect(yield* answers(id, { answer: "palabra ".repeat(700) })).toMatchObject({ state: "answered" })
  }))

  test("nothing for a block of code with no end: the answer is the last text of its record", files, Effect.gen(function*() {
    const answer = "Así:\n```\nconst a = 1"
    expect(yield* answers("2026-12-23-menu", { answer })).toMatchObject({ state: "answered" })
    expect(under((yield* askOf("2026-12-23-menu")).value, "Respuesta")).toBe(answer)
  }))

  test("already-answered: with another text. With the same one it says the same", files, Effect.gen(function*() {
    const first = yield* answers("2026-12-23-menu")
    expect(yield* answers("2026-12-23-menu")).toEqual(first)
    expect(yield* refusal(answers("2026-12-23-menu", { answer: "Otra cosa." }))).toBe("already-answered")
    expect((yield* news("2026-12-23-menu")).filter(({ kind }) => kind === "product.answered")).toHaveLength(1)
  }))

  test("with code 2, the keys of something else", files, Effect.gen(function*() {
    const wrong = [["2026-12-23-menu", {}], ["2026-12-23-menu", { answer: "Uno", saw: "Dos" }], ["2026-12-23-cenas", { answer: "Uno" }], ["2026-12-23-cenas", { ...sheet, answer: "Uno" }], ["2026-12-23-prototipo", sheet]] as const
    for (const [id, given] of wrong) expect(yield* endOf(answers(id, given))).toMatchObject({ _tag: "Misused" })
  }))
})

test("a 2.0.3 sheet, its open ask and old rounds read as written and still wake Product", {
  ...withSheet,
  ...askFile("2026-12-23-cenas", "La ficha", { for: "sheet", requests: ["2026-12-23-cenas"] }),
  ...roundFile(11, "Palabras 11")
}, Effect.gen(function*() {
  const id = "2026-12-23-cenas"
  const records = yield* Records
  expect((yield* records.get("product")).value.header).toMatchObject({ closed: { words: "Sí, así", round: 1 }, start: "data" })
  const old = (yield* records.get("product-round", "11")).text
  expect(old).toBe(roundFile(11, "Palabras 11")["product/rounds/11.md"])
  expect(yield* owedOf("product")).toMatchObject([{ class: 1, address: productOf(id), subject: id }])
  const ask = yield* askOf(id)
  expect(factsOf(ask)).toEqual({ for: "sheet", rev: 1 })
  expect(wakesProduct(ask)).toMatchObject({ kind: "product.asked", to: productOf(id), body: { request: id, what: "La ficha" } })
  yield* answers(id, { text: "Nuevo" })
  expect(yield* owedOf("product")).toEqual([])
  expect((yield* records.list("product-round")).map(({ text }) => text)).toEqual([old])
}))

/** What the supervisor sends when nobody was told of the first one. */
const saidByTheDuty = (id: string) =>
  owed((duties) =>
    Effect.gen(function*() {
      const its = (yield* duties.now).find(({ kind, subject }) => kind === "product" && subject === id)!
      return { its, message: yield* duties.message(its) }
    }))

describe("the message of the duty", () => {
  test("is the one that `product ask` sent, with its id, also when the name got a number", withSheet, Effect.gen(function*() {
    const first = yield* asks()
    const second = yield* asks({ what: "¿Qué ve primero?" })
    expect(second.id).toBe(`${first.id}-2`)
    for (const { id } of [first, second]) {
      const { message } = yield* saidByTheDuty(id)
      expect(yield* (yield* Store).rows("outbox", { subject: id })).toMatchObject([{ message: message.id, kind: "product.asked", address: productOf(id) }])
    }
  }))

  test("has the id of the first attempt for a reply, and another one for a new revision", {
    ...started,
    ...askFile("2026-12-23-cenas", "La ficha", {
      for: "sheet", requests: ["2026-12-23-cenas"], rev: 2,
      replies: [{ by: "controller", rev: 2, at: "2026-12-23T09:00:00.000Z", words: "Palabras" }]
    })
  }, Effect.gen(function*() {
    const { its: { id: duty, revision }, message } = yield* saidByTheDuty("2026-12-23-cenas")
    expect(message).toMatchObject({ kind: "product.replied", body: { words: "Palabras" }, id: dutyMessageId({ duty, revision, given: 0, attempt: 0 }) })
    const ask = yield* askOf("2026-12-23-cenas")
    expect(wakesProduct(ask).id).toBe(message.id)
    expect(wakesProduct({ ...ask, value: { ...ask.value, header: { ...ask.value.header, rev: 3 } } }).id).not.toBe(message.id)
  }))
})

describe("a program that died in the middle", () => {
  const id = "2026-12-23-menu"

  test("recovers a 2.0.3 reply with its old record, message and open duty once", {
    ...started,
    ...askFile(id, "La ficha", { for: "sheet", state: "answered" }),
    ...sheetFile({ ask: id, state: "draft", closed: null })
  }, Effect.gen(function*() {
    const store = yield* Store
    const words = "También los mercados."
    const text = roundFile(11, words, { ask: id })["product/rounds/11.md"]!
    yield* store.transaction((tx) => tx.intend({
      id: Uuid.make("00000000-0000-4000-8000-000000000011"), kind: "product", subject: id,
      data: {
        by: "controller", says: "Reply", log: [], event: null, closes: id,
        records: [
          { kind: "product-ask", id, rev: 1, text: Object.values(askFile(id, "La ficha", { for: "sheet" }))[0]! },
          { kind: "product-round", id: "11", rev: 0, text }
        ],
        message: { kind: "product.replied", from: "controller", to: productOf(id), subject: id, body: { round: 11, words } }
      }
    }))
    const [left] = yield* openIntents
    expect([yield* finishIntent(left!), yield* finishIntent(left!)]).toEqual([true, true])
    expect((yield* (yield* Records).get("product-round", "11")).text).toBe(text)
    expect(yield* news(id)).toMatchObject([{ kind: "product.replied", to: productOf(id), body: { round: 11, words } }])
    expect(yield* owedOf("product")).toMatchObject([{ address: productOf(id), subject: id }])
    expect(yield* openIntents).toEqual([])
  }))

  test("and whose message the duty sent before it was finished: there is one, also when the name got a number", withSheet, Effect.gen(function*() {
    const store = yield* Store
    for (const [name, what] of [[id, "¿Qué ve Ana?"], [`${id}-2`, "¿Qué ve primero?"]] as const) {
      const left = yield* dieIn(true, asks({ what }))
      const { message } = yield* saidByTheDuty(name)
      yield* store.transaction((tx) => tx.send(message))
      expect(yield* finishIntent(left)).toBe(true)
      expect(yield* store.rows("outbox", { subject: name })).toMatchObject([{ message: message.id, kind: "product.asked" }])
      expect(yield* openIntents).toEqual([])
    }
  }))

  for (const records of [false, true]) {
    const where = records ? "after the records" : "before the records"
    test(`is finished by the next start, once, and it died ${where}`, withSheet, Effect.gen(function*() {
      const asking = yield* dieIn(records, asks())
      expect(yield* news(id)).toEqual([])
      expect([yield* finishIntent(asking), yield* finishIntent(asking)]).toEqual([true, true])
      expect((yield* news(id)).map(({ kind }) => kind)).toEqual(["product.asked"])
      expect(yield* asks()).toEqual({ id, for: "question", state: "asked" })

      const answering = yield* dieIn(records, answers(id))
      expect([yield* finishIntent(answering), yield* finishIntent(answering)]).toEqual([true, true])
      expect((yield* news(id)).map(({ kind }) => kind)).toEqual(["product.answered"])
      expect((yield* askOf(id)).value.header).toMatchObject({ rev: 2, state: "answered" })
      expect(yield* openIntents).toEqual([])
      expect(yield* idsOf).toEqual([id])
    }))

    test(`is finished by the same call again, and it died ${where}`, withSheet, Effect.gen(function*() {
      yield* dieIn(records, asks())
      expect(yield* asks()).toMatchObject({ id, state: "asked" })
      yield* dieIn(records, answers(id))
      expect(yield* answers(id)).toMatchObject({ id, state: "answered" })
      expect(yield* news(id)).toHaveLength(2)
      expect(yield* idsOf).toEqual([id])
      expect(yield* openIntents).toEqual([])
    }))
  }
})
