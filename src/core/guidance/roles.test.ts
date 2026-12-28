import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { pointText, stageText, targetText } from "../architectures/fixtures/method.ts"
import type { Need } from "../services/capabilities.ts"
import { architectureKinds } from "../schema/records/architecture.ts"
import { askFile, roundFile, sheetFile } from "../product/fixtures/files.ts"
import { Guidance } from "../services/guidance.ts"
import { Store } from "../services/store.ts"
import { address, at, decisionFile, architectureFile, architectureText, facturas, itemFile, requestFile, researchFile, uuid, valuesOf } from "./fixtures/facturas.ts"

// What the prompts of the researcher, the product role, the architect and the reader of an architecture say of what they are about.

const has = new Set<Need>(["subagents", "web", "image-input"])
const briefOf = (who: string) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(new Date(at("11:00")).getTime())
    return yield* (yield* Guidance).brief(address(who), has)
  })
const refusedBy = (who: string) => Effect.flip(briefOf(who)) as unknown as Effect.Effect<{ readonly rule?: string; readonly says: string }, never, Guidance>


describe("the researcher", () => {
  const files = { ...researchFile("2026-12-23-zones", "Where does the store keep the time zone of a customer?"), ...researchFile("2026-12-22-old", "What did we use?", { state: "dropped" }) }

  it.effect("gets its question and the context of a 2.0.3 record, and nothing that moves", () =>
    Effect.gen(function*() {
      const { system, text, turn } = yield* briefOf("researcher/2026-12-23-zones")
      const slots = yield* valuesOf("researcher/2026-12-23-zones")
      assert.equal(slots["project.name"], "Facturas")
      assert.equal(slots["research.question"], "Where does the store keep the time zone of a customer?")
      assert.equal(slots.asked_by, "line-cto/web")
      assert.include(slots["research.known"], "the store keeps UTC")
      assert.include(slots["research.known"], "whether the date is made on the server")
      assert.include(slots["research.known"], "one file and line that shows it")
      assert.strictEqual(system, text)
      assert.strictEqual(turn, "")
    }).pipe(Effect.provide(facturas({ records: files }))))

  it.effect("nobody is at a question that is not there, or that waits for no answer", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* refusedBy("researcher/2026-12-23-nothing")).rule, "no-such-address")
      assert.include((yield* refusedBy("researcher/2026-12-22-old")).says, "is `dropped`")
    }).pipe(Effect.provide(facturas({ records: files }))))
})

describe("the product role", () => {
  const confirmed = (id: string, hour: string) =>
    Effect.flatMap(Store, (store) =>
      Effect.andThen(
        TestClock.setTime(new Date(at(hour)).getTime()),
        store.transaction((tx) => tx.send({ kind: "request.confirmed", from: address("controller"), to: address("general-cto"), subject: id, body: { text: "Sí" } }))
      ))
  const files = {
    ...sheetFile(),
    ...askFile("2026-12-23-menu", "¿Qué tiene que poder hacer Ana en el menú?", { asked_by: "line-cto/web" }),
    ...askFile("2026-12-22-antes", "¿Y antes?", { state: "answered" }, "Nada."),
    ...askFile("2026-12-20-cenas", "La ficha", { for: "sheet", state: "closed", closed: { at: at("09:00"), words: "Sí" } }),
    ...askFile("2026-12-23-prueba", "Lo que Ana prueba", { for: "trial", milestone: "m1" }),
    ...requestFile("2026-12-20-vieja", "La de antes", { state: "confirmed", evidence: null }),
    ...requestFile("2026-12-23-desayunos", "Quiero desayunos", { state: "confirmed", evidence: null }),
    ...requestFile("2026-12-23-borrador", "Un borrador", { state: "draft", evidence: null }),
    ...decisionFile("2026-12-21-comida", "¿Qué comida va primero?", { state: "answered", answer: { key: "A", words: "la A", at: at("10:30") } }),
    ...decisionFile("2026-12-19-vieja", "¿Una vieja?", { state: "answered", answer: { key: "A", words: "la A", at: at("08:00") } }),
    ...decisionFile("2026-12-22-abierta", "¿Una abierta?")
  }

  it.effect("gets what it is asked, the sheet path, and what the owner said since the last sheet", () =>
    Effect.gen(function*() {
      yield* confirmed("2026-12-20-vieja", "08:00")
      yield* TestClock.setTime(new Date(at("09:30")).getTime())
      yield* (yield* Store).transaction((tx) =>
        tx.send({ kind: "product.answered", from: address("product/2026-12-20-cenas"), to: address("controller"), subject: "2026-12-20-cenas", body: { ask: "2026-12-20-cenas" as never, round: 1 as never } }))
      yield* confirmed("2026-12-23-desayunos", "10:00")
      const { turn } = yield* briefOf("product/2026-12-23-menu")
      const slots = yield* valuesOf("product/2026-12-23-menu")
      assert.equal(slots["project.name"], "Facturas")
      assert.equal(slots.asked_by, "line-cto/web")
      assert.equal(slots["product.ask"], "a question. ¿Qué tiene que poder hacer Ana en el menú?")
      assert.equal(slots["product.path"], "/…/facturas/.mstack/records/product.md (closed)")
      assert.include(slots["product.unread"]!, "`request/2026-12-23-desayunos`, Quiero desayunos and `decision/2026-12-21-comida`, ¿Qué comida va primero?. Each is in")
      assert.isUndefined(slots["product.reply"])
      assert.isUndefined(slots["milestone.title"])
      assert.include(turn, "You owe nothing now.")
    }).pipe(Effect.provide(facturas({ records: files }))))

  it.effect("an old open ask points to its original request and only its own correspondence", () =>
    Effect.gen(function*() {
      const slots = yield* valuesOf("product/2026-12-23-cenas")
      assert.include(slots["product.ask"]!, "requests/2026-12-23-desayunos.md")
      assert.include(slots["product.ask"]!, "product/rounds/11.md")
      assert.notInclude(slots["product.ask"]!, "product/rounds/12.md")
    }).pipe(Effect.provide(facturas({ records: {
      ...files,
      ...askFile("2026-12-23-cenas", "La ficha", { for: "sheet", requests: ["2026-12-23-desayunos"] }),
      ...roundFile(11, "También los mercados."),
      ...roundFile(12, "Otra cosa.", { ask: "2026-12-20-cenas" })
    } }))))

  it.effect("and of a trial, the milestone and how the product is started", () =>
    Effect.gen(function*() {
      const slots = yield* valuesOf("product/2026-12-23-prueba")
      assert.equal(slots["milestone.title"], "Se puede facturar")
      assert.equal(slots["serve.how"], "`npm start`")
    }).pipe(Effect.provide(facturas({ records: files, yaml: { start: "docs/run.md", serve: { command: "npm start", ready: { path: "/" } } } }))))

  it.effect("with no `serve`, the page that says it. With no sheet, that there is none", () =>
    Effect.gen(function*() {
      const slots = yield* valuesOf("product/2026-12-23-prueba")
      assert.equal(slots["serve.how"], "docs/run.md")
      assert.equal(slots["product.path"], "there is none yet")
      assert.equal(slots["product.unread"], "none")
    }).pipe(Effect.provide(facturas({ records: askFile("2026-12-23-prueba", "Lo que Ana prueba", { for: "trial", milestone: "m1" }), yaml: { start: "docs/run.md" } }))))

  it.effect("nobody is at what was not asked, or is over", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* refusedBy("product/2026-12-23-nada")).rule, "no-such-address")
      assert.include((yield* refusedBy("product/2026-12-22-antes")).says, "is `answered`")
      assert.include((yield* refusedBy("product/2026-12-20-cenas")).says, "is `closed`")
    }).pipe(Effect.provide(facturas({ records: files }))))
})

describe("who writes an architecture", () => {
  const files = {
    ...architectureFile("2026-12-23-tax", { items: ["WEB-014"], must_hold: ["a sent invoice never changes.", "the PDF and the list agree"] }, "# Taxes\n\n## Problem\nAn invoice of Tokyo has the tax of the day before.\n"),
    ...architectureFile("2026-12-20-zones", { state: "decided", fresh_read: uuid(9) }, `${architectureText}\n## Fresh read\nIt passed.\n`),
    ...decisionFile("2026-12-21-tax", "¿Qué impuesto va primero?", { state: "answered", blocks: ["WEB-014"], answer: { key: "A", words: "la A", at: at("09:00") } }),
    ...itemFile("WEB-014", "The tax of an invoice")
  }

  it.effect("gets the problem, what waits for it, what was decided before, and the step of what it sees", () =>
    Effect.gen(function*() {
      const { turn } = yield* briefOf("architect/2026-12-23-tax")
      const slots = yield* valuesOf("architect/2026-12-23-tax")
      assert.equal(slots["project.name"], "Facturas")
      assert.equal(slots["architecture.problem"], "An invoice of Tokyo has the tax of the day before.")
      assert.equal(slots["architecture.must_hold"], "a sent invoice never changes; the PDF and the list agree")
      assert.include(slots["architecture.items"]!, "WEB-014 (The tax of an invoice)")
      assert.include(slots["architecture.decisions"]!, "`decision/2026-12-21-tax`, ¿Qué impuesto va primero? A")
      assert.include(slots["architecture.decisions"]!, "`architecture/2026-12-20-zones`, The dates")
      assert.include(turn, "2026-12-23-tax is drafting.")
    }).pipe(Effect.provide(facturas({ records: files }))))

  const system = { "system.md": "---\nformat: \"2.0\"\nrev: 1\n---\n# The system\n\n## The web\nOne process.\n" }
  for (const kind of architectureKinds) {
    it.effect(`one of the kind ${kind} has its block and no other, and who decides on it`, () =>
      Effect.gen(function*() {
        const slots = yield* valuesOf("architect/2026-12-23-tax")
        assert.equal(slots["architecture.decided_by"], "`line-cto/web`")
        assert.deepStrictEqual(architectureKinds.filter((one) => slots[`architecture.${one}`] !== undefined), [kind])
        assert.equal(slots[`architecture.${kind}`], kind === "stage" ? "2-growth" : "yes")
        assert.isUndefined(slots["architecture.exists"])
        assert.equal(slots["target.line"], "there is none yet")
        assert.equal(slots["stage.line"], "there is none yet")
      }).pipe(Effect.provide(facturas({ records: architectureFile("2026-12-23-tax", { kind, stage: kind === "stage" ? "2-growth" : null }, architectureText) }))))
  }

  it.effect("knows the goal, the stage of today with its signals, and that something runs already", () =>
    Effect.gen(function*() {
      const slots = yield* valuesOf("architect/2026-12-23-tax")
      const records = "/…/facturas/.mstack/records/architecture"
      assert.equal(slots["target.line"], `«Que un estudio facture sin errores», in \`${records}/target.md\``)
      assert.equal(slots["stage.line"], `\`1-launch\`, in \`${records}/stages/1-launch.md\`. It is about to end when: The invoices of the busiest minute, over 8 a second, and it runs out at 10 a second`)
      assert.equal(slots["architecture.exists"], "yes")
    }).pipe(Effect.provide(facturas({
      records: {
        ...architectureFile("2026-12-23-tax", {}, architectureText),
        ...system,
        "architecture/target.md": targetText({ rev: 1, from: "2026-12-20-target", stage: "1-launch" }),
        "architecture/stages/1-launch.md": stageText(1, {
          rev: 1,
          from: "2026-12-20-target",
          state: "current",
          triggers: [{ id: "minute", measure: "The invoices of the busiest minute", unit: "a second", when: "over", near: 8, full: 10, lead: "A month for the move" }]
        })
      }
    }))))

  it.effect("a page of the system with no part says nothing of one", () =>
    Effect.gen(function*() {
      assert.isUndefined((yield* valuesOf("architect/2026-12-23-tax"))["architecture.exists"])
    }).pipe(Effect.provide(facturas({ records: { ...files, "system.md": system["system.md"].split("## ")[0]! } }))))

  it.effect("nobody writes one that was decided", () =>
    Effect.gen(function*() {
      assert.equal((yield* refusedBy("architect/2026-12-20-zones")).rule, "no-such-address")
      assert.strictEqual((yield* refusedBy("architect/2026-12-23-nothing")).rule, "no-such-address")
    }).pipe(Effect.provide(facturas({ records: files }))))
})

describe("who reads an architecture", () => {
  const files = { ...architectureFile("2026-12-23-tax", { state: "proposed" }, architectureText), ...architectureFile("2026-12-23-draft") }

  it.effect("gets where it is, and what it has to answer", () =>
    Effect.gen(function*() {
      const slots = yield* valuesOf("reviewer/architecture/2026-12-23-tax")
      assert.equal(slots["project.name"], "Facturas")
      assert.equal(slots["architecture.slug"], "2026-12-23-tax")
      assert.equal(slots["architecture.path"], "/…/facturas/.mstack/records/architecture/adr/2026-12-23-tax.md")
      assert.deepStrictEqual((yield* briefOf("reviewer/architecture/2026-12-23-tax")).missing, [])
    }).pipe(Effect.provide(facturas({ records: files, yaml: { product: ["web"] } }))))

  const roundsIn = (...revs: ReadonlyArray<number>) =>
    `${architectureText}\n## Fresh read\n${revs.map((rev, at) => `### Round ${at + 1}, failed\n\nOf its version ${rev}.\n\n- f1: The PDF is made on the server`).join("\n\n")}\n`

  it.effect("who attacks one point reads that one alone", () =>
    Effect.gen(function*() {
      const attacks = (yield* briefOf("reviewer/architecture/2026-12-23-tax/tax-twice")).text
      const point = yield* valuesOf("reviewer/architecture/2026-12-23-tax/tax-twice")
      assert.equal(point["mode.point"], "yes")
      assert.include(point["decision.text"]!, "The tax of the day of the sale.")
      assert.isUndefined(point["architecture.path"])
      for (const hidden of ["adr/2026-12-23-tax.md", "architecture-inventory", "On the server.", "In the browser"]) assert.notInclude(attacks, hidden)
      const all = yield* valuesOf("reviewer/architecture/2026-12-23-tax/whole")
      assert.equal(all["mode.whole"], "yes")
      assert.equal(all["architecture.points"], "/…/facturas/.mstack/records/architecture/points")
      assert.include((yield* refusedBy("reviewer/architecture/2026-12-23-tax/other")).says, "has no point `other`")
    }).pipe(Effect.provide(facturas({
      records: {
        ...architectureFile("2026-12-23-tax", { state: "proposed", rev: 2, level: 2, points: ["tax-twice"] }, roundsIn(1).replace("- f1:", "- tax-twice-f1, rejected: It cannot happen\n- f1:")),
        "architecture/points/tax-twice.md": pointText([{ at: "today", state: "closed" }], { rev: 1, novel: true, from: "2026-12-23-tax", decided: null }, "The tax of the day of the sale.")
      }
    }))))

  it.effect("nobody reads a draft", () =>
    Effect.gen(function*() {
      assert.include((yield* refusedBy("reviewer/architecture/2026-12-23-draft")).says, "is `drafting` and waits for no reader")
    }).pipe(Effect.provide(facturas({ records: files }))))
})
