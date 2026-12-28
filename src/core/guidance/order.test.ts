import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { startingRecords } from "../../../test/support/world.ts"
import answer from "../../programs/answer.ts"
import architecture from "../../programs/architecture.ts"
import guide from "../../programs/guide.ts"
import inbox from "../../programs/inbox.ts"
import { decisionFile, generalCto, itemFile, requestFile } from "../../programs/owner-side/fixtures/desk.ts"
import { several } from "../../programs/owner-side/fixtures/several.ts"
import request from "../../programs/request.ts"
import product from "../../programs/product.ts"
import release from "../../programs/release.ts"
import research from "../../programs/research.ts"
import send from "../../programs/send.ts"
import { one, owedOf, submits, written } from "../architectures/fixtures/programs.ts"
import { architectOf } from "../architectures/messages.ts"
import { sheetFile } from "../product/fixtures/files.ts"
import { productOf } from "../product/now.ts"
import { researcherOf } from "../questions/messages.ts"
import { Address } from "../schema/address.ts"
import { DatedId } from "../schema/ids.ts"
import { layerTeam, refusal } from "../stages/fixtures/team.ts"
import { Sent } from "../program/contracts/shared.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { base } from "./fixtures/facturas.ts"
import { bodyOf } from "./fixtures/texts.ts"

const web = Address.make("line-cto/web")
/** Run the calls against the real programs, including their refusals. */
const follow = (steps: Readonly<Record<string, Effect.Effect<unknown, unknown, any>>>) =>
  Effect.forEach(Object.values(steps), (step) => step, { discard: true })

describe("the product role", () => {
  it.effect("follows its steps with the real programs, with a sheet that the owner closed", () =>
    (Effect.gen(function*() {
      const { id } = yield* one(web, product, "ask", { slug: "menu", for: "question", what: "What does Ana need in the menu?" })
      const role = productOf(id)
      yield* follow({
        research_ask: Effect.gen(function*() {
          const question = { question: "Which recipes give the servings?", known: "nothing" }
          expect(yield* refusal(one(role, research, "ask", { questions: [{ ...question, question: " " }] }))).toBe("research-question")
          const { id: its } = yield* one(role, research, "ask", { questions: [question] })
          expect((yield* owedOf("product"))[0]!.waits_for).toBe("reply")
          yield* one(researcherOf(its), research, "answer", { id: its, answer: "Three. src/dates.txt:3, read" })
        }),
        product_answer: Effect.gen(function*() {
          expect(yield* refusal(one(role, product, "answer", { id, answer: " " }))).toBe("empty-field")
          expect(yield* one(role, product, "answer", { id, answer: "The ingredients and the quantities." })).toMatchObject({ state: "answered", to: web })
        })
      })
      expect(yield* owedOf("product")).toEqual([])
    }) as Effect.Effect<unknown>).pipe(
      Effect.provide(layerTeam({
        records: { files: { ...startingRecords({ lines: ["web", "core"], started_on: "2.0" }), ...sheetFile() } }
      }) as any)
    ) as Effect.Effect<unknown>, 30_000)
})

describe("an architecture", () => {
  it.effect("its architect and its readers follow their steps with the real programs", () =>
    (Effect.gen(function*() {
      const asked = yield* one(web, architecture, "ask", { slug: "invoice-dates", items: [], problem: "The date of the invoice 1040", must_hold: [], left_out: "The receipts" })
      const id = asked.id as DatedId
      const architect = architectOf(id)
      const question = { question: "Where is the zone?", known: "nothing" }

      yield* follow({
        research_ask: Effect.gen(function*() {
          expect(yield* refusal(one(architect, research, "ask", { questions: [{ ...question, question: " " }] }))).toBe("research-question")
          const { id: its } = yield* one(architect, research, "ask", { questions: [question] })
          expect((yield* owedOf("pending"))[0]!.address).toBe(architect)
          yield* one(researcherOf(its), research, "answer", { id: its, answer: "In src/zones.txt:3, read." })
        }),
        send: Effect.gen(function*() {
          const { id: draft } = yield* one(architect, send, "only", { address: web, text: `${written.text} Should receipts use the same date?` })
          expect(yield* (yield* Store).row("outbox", { message: draft })).toMatchObject({ kind: "question", from_address: architect, address: web })
          yield* one(web, send, "only", { address: architect, reply_to: draft, text: "The owner says to leave receipts out and go ahead." })
        }),
        architecture_submit: Effect.gen(function*() {
          expect(yield* submits(architect, id)).toMatchObject({ state: "proposed" })
        })
      })
      expect(yield* one(web, architecture, "decide", { slug: id, why: "The PDF and the list agree" })).toMatchObject({ state: "decided" })
    }) as Effect.Effect<unknown>).pipe(Effect.provide(layerTeam() as any)) as Effect.Effect<unknown>, 30_000)
})

describe("the chat of a portfolio", () => {
  it.effect("follows its steps with the real programs, and the one that it does out of order is refused", () =>
    Effect.gen(function*() {
      yield* setClock()
      const decision = "2026-12-19-color"
      const its = yield* several({
        facturas: { files: { "requests/2026-12-10-fin.md": requestFile({ state: "done", items: ["WEB-001"], evidence: ["se abrió"] }), "backlog/WEB-001.md": itemFile("WEB-001", { state: "done" }) } },
        agenda: { files: { [`decisions/${decision}.md`]: decisionFile({}, "¿Qué color?") } }
      })
      const agenda = { project: "agenda" }
      const facturas = { project: "facturas" }
      const openGuide = (id: string) => Effect.gen(function*() {
        expect(yield* its.run(guide, "only", { id }, facturas)).toEqual([bodyOf(id)])
      })
      let mark = ""
      let asked: Readonly<Record<string, unknown>> = {}
      const follows: Readonly<Record<string, Effect.Effect<unknown, unknown>>> = {
        "inbox --all": Effect.gen(function*() {
          const items = yield* its.run(inbox, "only", { all: true })
          expect(items.map((one) => `${one["project"]} ${one["class"]}`)).toEqual(["agenda decision", "facturas request-done"])
          mark = items[0]!["mark"] as string
        }),
        "guide interview --project <name>": openGuide("interview"),
        "guide adopt-a-project": openGuide("adopt-a-project"),
        "guide change-level": openGuide("change-level"),
        "guide diagrams": openGuide("diagrams"),
        "request draft --project <name>": Effect.gen(function*() {
          asked = (yield* its.run(request, "draft", { text: "Que la factura tenga el logo.\n\nSe ve en el PDF." }, facturas))[0]!
        }),
        "request confirm": Effect.gen(function*() {
          expect(yield* its.run(request, "confirm", { id: asked["id"], text: asked["hash"] }, facturas)).toMatchObject([{ state: "confirmed" }])
        }),
        "answer --project <name>": Effect.gen(function*() {
          const given = { decision, option: "A", words: "Azul" }
          // The owner did not see it yet, so what they said is of something else
          expect(yield* Effect.flip(its.run(answer, "only", given, agenda))).toMatchObject({ rule: "never-shown" })
          yield* its.run(inbox, "only", { shown: mark }, agenda)
          expect(yield* its.run(answer, "only", given, agenda)).toMatchObject([{ state: "answered" }])
        }),
        "request accept": Effect.gen(function*() {
          expect(yield* its.run(request, "accept", { id: "2026-12-10-fin", tried: "Se abrió la factura y tiene su fecha" }, facturas)).toMatchObject([{ state: "accepted" }])
        }),
        "inbox --shown <mark>": Effect.gen(function*() {
          expect(yield* its.run(inbox, "only", { all: true })).toEqual([])
          const line = "Tamaño: 1 (logo en PDF) | Riesgo: bajo (molestia sin pérdida) | Incertidumbre: resuelta"
          const text = `${asked["id"]}\n${line}`
          const [sent] = yield* its.run(send, "only", { address: Address.make("controller"), text, note: true }, { ...facturas, caller: generalCto })
          const { id } = Schema.decodeUnknownSync(Sent)(sent)
          const items = yield* its.run(inbox, "only", { all: true })
          expect(items).toMatchObject([{ project: "facturas", text: `Proyecto: facturas\n\nEl equipo respondió:\n\n${text}`, next: `mstack inbox --shown ${items[0]!["mark"]} --project facturas` }])
          yield* its.run(inbox, "only", { shown: items[0]!["mark"] }, facturas)
          const kept = Effect.flatMap(Store, (store) => store.row("outbox", { message: id }))
          expect(yield* its.in("facturas")(kept)).toMatchObject({ address: "controller", reply_to: null, kind: "reply" })
          expect(yield* its.in("agenda")(kept)).toBeUndefined()
          expect(yield* its.in("facturas")(Effect.flatMap(Store, (store) => store.row("outbox", { reply_to: id })))).toBeUndefined()
          expect(yield* its.run(inbox, "only", { all: true })).toEqual([])
        }),
        "release approve <release>": Effect.gen(function*() {
          const id = DatedId.make("2026-12-23-production")
          const records = yield* its.in("agenda")(Records)
          const infra = Address.make("infrastructure-cto")
          const pending = {
            format: "2.0", rev: 1, state: "pending", environment: "production", destructive: false,
            shown: base, head: null, approved_at: null, result: null, health: null, log: null
          } as const
          const question = {
            format: "2.0", rev: 1, kind: "release", state: "asked", asked_by: infra, release: id, blocks: [], answer: null,
            options: [{ key: "A", text: "Sí", recommended: true }, { key: "B", text: "No" }]
          } as const
          yield* records.write({
            by: infra, message: "Propose the release",
            records: [
              { kind: "release", id, rev: 0, value: { header: pending, before: "", sections: [] } },
              { kind: "decision", id: "2026-12-23-release-production", rev: 0, value: { header: question, before: "# ¿Sale a producción?\n", sections: [] } }
            ]
          })
          const given = { release: id, words: "Sí, que salga." }
          const here = Layer.merge(Layer.mock(Git)({ run: () => Effect.succeed("") }), Layer.mock(Tree)({ base: Effect.succeed(base) }))
          const [questionShown] = yield* its.run(inbox, "only", {}, agenda)
          yield* its.run(inbox, "only", { shown: questionShown!["mark"] }, agenda)
          expect(yield* its.run(release, "approve", given, agenda).pipe(Effect.provide(here))).toMatchObject([{ release: id, state: "approved" }])
          expect((yield* records.get("release", id)).value.header).toMatchObject({ approved_by: "owner", words: given.words })
        })
      }
      yield* follow(follows)
    }).pipe(Effect.scoped))
})
