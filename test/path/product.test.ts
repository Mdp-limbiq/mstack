import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { bodyOf } from "../../src/core/guidance/fixtures/texts.ts"
import { askFile, roundFile, sheetFile } from "../../src/core/product/fixtures/files.ts"
import { Address } from "../../src/core/schema/address.ts"
import { Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, calls, gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { defaultProject } from "../support/world.ts"
import { resultsOf } from "./case.ts"
import { askForCut } from "./cut-here.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, isRole, roleIn, tells, wasTold, worldOf } from "./team.ts"

// The product role in the real dsh, with its prompt, its duty and its programs, in a project whose sheet the owner closed.
// The test wrote that sheet. The model is a script that follows the steps of the prompt.

const row = { model: "model-a", effort: "high", pool: "main" } as const
const cto = Address.make("general-cto")

const startedWorld = (records: Readonly<Record<string, string>> = {}) =>
  worldOf({
    project: { started_on: "2.0", roles: { ...defaultProject.roles, researcher: row, product: row } },
    records: { ...sheetFile(), ...records }
  })
type World = Effect.Success<ReturnType<typeof startedWorld>>

const role = (name: string, about: string, turns: (request: ModelRequest) => Step) => roleIn(name, "product", about, turns)
const asking = (slug: string) => ({ slug, for: "question", what: `¿Qué necesita Ana en ${slug}?` })
/** What it was asked is in its prompt, and its id is filled in by the host. */
const answers = (text: string) => (request: ModelRequest): Step =>
  didWell(request, "product_answer") > 0 ? say("It is answered.") : call("product_answer", { answer: text })

const askOf = (world: World, slug: string) =>
  Effect.gen(function*() {
    const names = (yield* world.git("ls-tree", "--name-only", "mstack/records", "product/asks/")).split("\n").filter((name) => name.endsWith(`-${slug}.md`))
    expect(names).toHaveLength(1)
    return { id: names[0]!.slice("product/asks/".length, -".md".length), text: yield* world.git("show", `mstack/records:${names[0]}`) }
  })
const texts = Effect.fnUntraced(function*(kind: "product.asked" | "product.answered") {
  const store = yield* Store
  return yield* Effect.forEach(yield* store.rows("outbox", { kind }), ({ body_path, body_sha256 }) => store.readText({ path: body_path, sha256: body_sha256 }))
})
/** Who asked read as many answers, and nobody works any more. */
const allAnswered = (many: number) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.gen(function*() {
      const read = yield* store.rows("inbox", { address: cto, kind: "product.answered", state: "done" })
      const working = yield* store.row("session", { state: { in: ["busy", "starting", "waiting"] } })
      const open = yield* store.row("session", { role: "product", state: { not: "ended" } })
      return read.length === many && working === undefined && open === undefined ? true : undefined
    })))

it.live("an ask wakes one session, that follows its prompt, waits for its researchers and answers once", () =>
  Effect.gen(function*() {
    const world = yield* startedWorld()
    const question = (text: string) => ({ question: text, known: "nothing" })
    const facts = ["Which recipes give the servings?", "Which ones give the quantities?"]
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) => wasTold(request, "Ask for the menu") && didWell(request, "product_ask") === 0 ? call("product_ask", asking("menu")) : undefined),
        role("product", "¿Qué necesita Ana en menu?", (request) => {
          if (didWell(request, "skill") === 0) return call("skill", { name: "product" })
          if (didWell(request, "record_get") === 0) return call("record_get", { kind: "product" })
          if (didWell(request, "research_ask") === 0) return call("research_ask", { questions: facts.map(question) })
          if (!facts.every((_, at) => wasTold(request, `The fact ${at + 1}.`))) return say("I wait for them.")
          // One that is refused, as a model does, and then the answer
          if (request.conversation.every(({ tool }) => tool !== "product_answer")) return call("product_answer", { answer: " " })
          return answers("Los ingredientes y las cantidades de cada receta. No lo que falta: no se sabe.")(request)
        }),
        ...facts.map((text, at) =>
          roleIn(`researcher ${at + 1}`, "researcher", text, (request) =>
            didWell(request, "research_answer") > 0
              ? say("It is answered.")
              : call("research_answer", { answer: `The fact ${at + 1}.` })))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* tells("Ask for the menu")
      yield* dsh.unlessItEnds(allAnswered(1))

      const { id, text } = yield* askOf(world, "menu")
      expect(text).toContain("state: answered")
      expect(text).toContain("Los ingredientes y las cantidades de cada receta.")
      const sessions = yield* store.rows("session", { role: "product" })
      expect(sessions).toMatchObject([{ address: `product/${id}`, model: "model-a" }])
      // Its own folder, that the base has
      expect(sessions[0]!.workspace).toContain(`_product-${id}`)
      const [first] = model.requestsOf("product")
      expect(isRole("product", { asked_by: "general-cto", "product.ask": "a question. ¿Qué necesita Ana en menu?", "product.unread": "none" })(first!)).toBe(true)
      expect(first!.system).toMatch(/\/.*\/product\.md \(closed\)/)
      expect(first!.conversation.filter(({ kind, text: said }) => kind === "user" && said.includes("product.asked from general-cto"))).toHaveLength(1)
      const [guide, sheet, , refused, given] = resultsOf(model, "product")
      expect(guide).toContain(bodyOf("product").split("\n")[0]!)
      expect(sheet).toContain("saber qué cocinar cada noche y qué comprar, sin pensarlo cada día")
      expect(sheet).toContain("Una etapa hasta que Ana pruebe el prototipo")
      expect(refused).toContain("empty-field")
      expect(given).toContain(id)
      expect(yield* texts("product.asked")).toHaveLength(1)
      expect(yield* texts("product.answered")).toMatchObject([expect.stringContaining("Los ingredientes y las cantidades de cada receta.")])
      const cto = model.requestsOf("general-cto").at(-1)!.conversation
      expect(cto.filter(({ kind, text: said }) => kind === "user" && said.includes(`product.answered from product/${id}`))).toHaveLength(1)
      expect(yield* store.rows("flag")).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

it.live("three questions at once are three sessions, and each one answers its own", () =>
  Effect.gen(function*() {
    const world = yield* startedWorld()
    const slugs = ["menu", "porciones", "recetas"]
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) =>
          wasTold(request, "Ask for all") && didWell(request, "product_ask") === 0 ? calls(slugs.map((slug) => ({ tool: "product_ask", args: asking(slug) }))) : undefined),
        ...slugs.map((slug) => role(slug, `¿Qué necesita Ana en ${slug}?`, answers(`La respuesta de ${slug}.`)))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* tells("Ask for all")
      yield* dsh.unlessItEnds(allAnswered(3))
      const ids = yield* Effect.forEach(slugs, (slug) =>
        Effect.map(askOf(world, slug), ({ id, text }) => {
          expect(text).toContain(`La respuesta de ${slug}.`)
          return id
        }))
      const sessions = yield* store.rows("session", { role: "product" })
      expect(sessions.map(({ address }) => address).toSorted()).toEqual(ids.map((id) => `product/${id}`).toSorted())
      expect(yield* texts("product.answered")).toHaveLength(3)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

it.live("a session that is cut answers after it", () =>
  Effect.gen(function*() {
    // The bus never knew of this ask: the duty says it
    const world = yield* startedWorld(askFile("2026-12-23-menu", "¿Qué necesita Ana en menu?"))
    const thinks = gate()
    let isFirst = true
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        role("product", "¿Qué necesita Ana en menu?", (request) => {
          if (!isFirst) return answers("Las cantidades.")(request)
          isFirst = false
          return say("I think.", { hold: thinks })
        })
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes
      const one = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* one.unlessItEnds(thinks.arrived)
      yield* processes.endGroup(one, 0)
      yield* one.exitCode
      yield* thinks.open
      const [before] = yield* store.rows("session", { role: "product" })

      const two = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* two.unlessItEnds(allAnswered(1))
      expect((yield* askOf(world, "menu")).text).toContain("Las cantidades.")
      expect((yield* store.rows("session", { role: "product" })).map(({ id }) => id)).toEqual([before!.id])
      expect(yield* texts("product.asked")).toHaveLength(1)
      expect(yield* texts("product.answered")).toHaveLength(1)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

it.live("a 2.0.3 ask wakes its own Product session, which writes the sheet and leaves the old round untouched", () =>
  Effect.gen(function*() {
    const id = "2026-12-23-ficha"
    const world = yield* startedWorld({ ...askFile(id, "La ficha de Facturas", { for: "sheet" }), ...roundFile(1, "Quiero armar las cenas.", { ask: id }) })
    const sheet = { text: "## El mapa\n\nLo que dijo Ana.\n" }
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(() => undefined),
        role("product", "La ficha de Facturas", (request) => {
          return didWell(request, "product_answer") > 0 ? say("The sheet is there.") : call("product_answer", sheet)
        })
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const told = yield* store.row("outbox", { kind: "product.answered" })
        const open = yield* store.row("session", { role: "product", state: { not: "ended" } })
        return told !== undefined && open === undefined ? true : undefined
      })))
      expect(resultsOf(model, "product")).toEqual([expect.stringContaining(id)])
      const shown = (path: string) => world.git("show", `mstack/records:${path}`)
      expect(yield* shown("product.md")).toMatch(/state: draft\n/)
      expect(yield* shown("product.md")).toContain(sheet.text.trimEnd())
      expect(yield* shown("product/rounds/1.md")).toBe(roundFile(1, "Quiero armar las cenas.", { ask: id })["product/rounds/1.md"]!.trimEnd())
      expect((yield* askOf(world, "ficha")).text).toMatch(/state: answered\n/)
      expect(yield* store.rows("outbox", { kind: "product.answered" })).toMatchObject([{ from_address: `product/${id}`, address: "controller" }])
      expect(yield* store.rows("session", { role: "product" })).toMatchObject([{ address: `product/${id}`, state: "ended" }])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

for (const program of ["ask", "answer"] as const) {
  it.live(`\`product ${program}\`, killed after its intent, is finished by the next start, once`, () =>
    Effect.gen(function*() {
      const world = yield* startedWorld()
      const model = yield* makeModelServer({
        sessions: [
          ctoThat((request) => wasTold(request, "Ask for the menu") && didWell(request, "product_ask") === 0 ? call("product_ask", asking("menu")) : undefined),
          role("product", "¿Qué necesita Ana en menu?", answers("Las cantidades."))
        ]
      })
      yield* Effect.gen(function*() {
        const store = yield* Store
        const processes = yield* Processes
        const cut = yield* askForCut(world.project, `before the record of product ${program}`)
        const one = yield* startDsh(world, model.url)
        yield* tells("Ask for the menu")
        yield* one.unlessItEnds(cut.arrived)
        yield* processes.endGroup(one, 0)
        yield* one.exitCode
        const [left] = yield* store.rows("intent", { done_at: null })
        expect(left).toMatchObject({ kind: "product" })

        const two = yield* startDsh(world, model.url)
        yield* two.unlessItEnds(allAnswered(1))
        expect(yield* two.log).toContain("was cut halfway, and it is finished")
        expect((yield* askOf(world, "menu")).text).toContain("Las cantidades.")
        expect(yield* texts("product.asked")).toHaveLength(1)
        expect(yield* texts("product.answered")).toHaveLength(1)
        expect(yield* store.rows("session", { role: "product" })).toHaveLength(1)
        expect(yield* store.rows("intent", { done_at: null })).toEqual([])
        expect(model.unexpected).toEqual([])
      }).pipe(Effect.provide(layerStoresOf(world)))
    }).pipe(Effect.provide(layerSystem)), 180_000)
}
