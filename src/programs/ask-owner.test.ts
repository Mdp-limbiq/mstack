import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock } from "../../test/support/clock.ts"
import type { Caller } from "../core/program/caller.ts"
import { Records } from "../core/services/records.ts"
import { Store } from "../core/services/store.ts"
import answer from "./answer.ts"
import askOwner from "./ask-owner.ts"
import inbox from "./inbox.ts"
import notifyOwner from "./notify-owner.ts"
import { act, actOnce, decisionFile, desk, fileOf, generalCto, itemFile, messages, noticeFile, refusal } from "./owner-side/fixtures/desk.ts"

const cto = { caller: generalCto }
const lineCto = (line: string) => ({ caller: { _tag: "Role", role: "line-cto", address: `line-cto/${line}`, session: "s-2" } satisfies Caller })
const infrastructure = { caller: { _tag: "Role", role: "infrastructure-cto", address: "infrastructure-cto", session: "s-3" } satisfies Caller }
const supervisor = { caller: { _tag: "Supervisor" } as const }

const given = {
  kind: "product",
  question: "¿Qué precio tiene el plan?",
  case: "Un estudio con 300 facturas al mes paga hoy $1500.",
  options: [
    { key: "A", text: "Un precio fijo", cost: "nada" },
    { key: "B", text: "Un precio por factura", cost: "USD 20 al mes", recommended: true }
  ]
}
/** The owner decides it by looking, so each option has its picture. */
const byLooking = { kind: "visual", options: given.options.map((one) => ({ ...one, picture: `docs/boton-${one.key}.png` })) }
const id = "2026-12-23-que-precio-tiene-el-plan"
const ask = (more: object = {}, as: object = cto) => actOnce(askOwner, "only", { ...given, ...more }, as)
const decision = (name: string) => Effect.map(Effect.flatMap(Records, (records) => records.get("decision", name)), ({ value }) => value.header)
const sent = (kind: "decision.asked" | "decision.answered") => Effect.flatMap(Store, (store) => store.rows("outbox", { kind }))
const asked = sent("decision.asked")

/** As the controller does: what the inbox prints, and then its mark. */
const show = Effect.gen(function*() {
  const [item] = yield* act(inbox, "only", {})
  yield* act(inbox, "only", { shown: item!["mark"] })
  return item!
})

describe("a decision for the owner", () => {
  it.effect("is written, reaches the inbox with its case and its options, and is answered", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* ask({ blocks: ["WEB-1"] })).toEqual({ id })
      expect(yield* decision(id)).toMatchObject({ state: "asked", asked_by: "general-cto", blocks: ["WEB-1"], answer: null })
      expect(yield* messages).toMatchObject([{ kind: "decision.asked", from_address: "general-cto", address: "controller", subject: id, wakes: "yes" }])
      const item = yield* show
      expect(item["text"]).toBe(
        "¿Qué precio tiene el plan?\n\nUn estudio con 300 facturas al mes paga hoy $1500.\n\n" +
          "B. (recomiendo) Un precio por factura. Costo: USD 20 al mes.\nA. Un precio fijo. Costo: nada."
      )
      yield* actOnce(answer, "only", { decision: id, option: "B", words: "Dale" })
      expect(yield* sent("decision.answered")).toMatchObject([{ address: "general-cto" }])
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1") }))))

  it.effect("needs no case and no cost, and a line CTO asks it too", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* actOnce(askOwner, "only", { kind: "product", question: given.question, options: [{ key: "A", text: "Uno fijo" }, { key: "B", text: "Uno por factura", recommended: true }] }, lineCto("web"))
      expect((yield* show)["text"]).toBe("¿Qué precio tiene el plan?\n\nB. (recomiendo) Uno por factura.\nA. Uno fijo.")
      yield* actOnce(answer, "only", { decision: id, option: "B", words: "Dale" })
      expect(yield* sent("decision.answered")).toMatchObject([{ address: "line-cto/web" }])
    }).pipe(Effect.provide(desk())))

  it.effect("that is made by looking gives the owner the picture of each option", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask({ ...byLooking, question: "¿Qué color?" }, lineCto("web"))
      expect((yield* show)["text"]).toContain(
        "B. (recomiendo) Un precio por factura. Costo: USD 20 al mes. Imagen: `docs/boton-B.png`.\nA. Un precio fijo. Costo: nada. Imagen: `docs/boton-A.png`."
      )
    }).pipe(Effect.provide(desk())))

  it.effect("is one while it is open, whoever repeats it, and is shown again only if its text changed", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask()
      const before = yield* show
      expect(yield* ask()).toEqual({ id })
      expect(yield* ask({}, supervisor)).toEqual({ id })
      expect(yield* asked).toHaveLength(1)

      // Written another way, it is still the same question
      expect(yield* ask({ question: "Que precio tiene el plan", case: "Un estudio con 400 facturas." })).toEqual({ id })
      expect(yield* asked).toHaveLength(2)
      const [after] = yield* act(inbox, "only", {})
      expect(after!["mark"]).not.toBe(before["mark"])
      // What was shown is not what it says now
      expect(yield* refusal(answer, "only", { decision: id, option: "A", words: "A" })).toBe("never-shown")
      yield* show
      expect(yield* actOnce(answer, "only", { decision: id, option: "A", words: "A" })).toMatchObject({ state: "answered" })
    }).pipe(Effect.provide(desk())))

  it.effect("changes what waits for it with no other message", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask()
      yield* ask({ blocks: ["WEB-1", "WEB-1"] })
      expect(yield* decision(id)).toMatchObject({ rev: 2, blocks: ["WEB-1"] })
      expect(yield* asked).toHaveLength(1)
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1") }))))

  it.effect("of another line CTO is another one, so that the answer goes to who asked", () =>
    Effect.gen(function*() {
      yield* setClock()
      const visual = { ...byLooking, question: "¿Qué color lleva el botón?" }
      const first = yield* ask(visual, lineCto("web"))
      const second = yield* ask({ ...visual, case: "El botón de cobrar." }, lineCto("app"))
      expect(second["id"]).toBe(`${first["id"]}-2`)
      expect(yield* decision(second["id"])).toMatchObject({ asked_by: "line-cto/app" })
    }).pipe(Effect.provide(desk())))

  it.effect("of another line CTO is another one with the same words too, and each one gets its answer", () =>
    Effect.gen(function*() {
      yield* setClock()
      const visual = { ...byLooking, question: "¿Qué color?" }
      const web = yield* ask({ ...visual, blocks: ["WEB-1"] }, lineCto("web"))
      const app = yield* ask({ ...visual, blocks: ["APP-1"] }, lineCto("app"))
      expect(app["id"]).toBe(`${web["id"]}-2`)
      // Each one that repeats its own finds its own
      expect(yield* ask({ ...visual, blocks: ["APP-1"] }, lineCto("app"))).toEqual(app)
      expect(yield* ask({ ...visual, blocks: ["WEB-1"] }, lineCto("web"))).toEqual(web)
      expect(yield* decision(web["id"])).toMatchObject({ asked_by: "line-cto/web", blocks: ["WEB-1"] })
      expect(yield* decision(app["id"])).toMatchObject({ asked_by: "line-cto/app", blocks: ["APP-1"] })
      for (const _ of [web, app]) {
        const item = yield* show
        yield* actOnce(answer, "only", { decision: (item["next"] as string).split(" ")[2]!, option: "A", words: "A" })
      }
      expect((yield* sent("decision.answered")).map(({ address }) => address).sort()).toEqual(["line-cto/app", "line-cto/web"])
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1"), "backlog/APP-1.md": itemFile("APP-1", { line: "app" }) }))))

  it.effect("of another line CTO that the owner answered first does not hide the one that is still open", () =>
    Effect.gen(function*() {
      yield* setClock()
      const color = { ...byLooking, question: "¿Qué color?" }
      const [web, app] = [{ ...color, case: "El botón de cobrar." }, { ...color, case: "El fondo del ingreso." }]
      const first = yield* ask(web, lineCto("web"))
      const second = yield* ask(app, lineCto("app"))
      yield* show
      yield* actOnce(answer, "only", { decision: first["id"], option: "A", words: "A" })

      expect(yield* ask(app, lineCto("app"))).toEqual(second)
      expect(yield* asked).toHaveLength(2)
      expect(yield* ask({ ...app, case: "El fondo de la página de ingreso." }, lineCto("app"))).toEqual(second)
      expect(yield* asked).toHaveLength(3)
      expect((yield* show)["text"]).toContain("El fondo de la página de ingreso.")
      // Who has its answer, and who has nothing open, is told of it
      expect(yield* ask(web, lineCto("web"))).toEqual({ ...first, answered: "A, «A»" })
      expect(yield* ask(web)).toEqual({ ...first, answered: "A, «A»" })
      yield* actOnce(answer, "only", { decision: second["id"], option: "B", words: "B" })
      expect(yield* ask(app, lineCto("app"))).toMatchObject({ answered: expect.any(String) })
    }).pipe(Effect.provide(desk())))

  it.effect("of the general CTO is corrected in its own, and not in the one of a line CTO with the same words", () =>
    Effect.gen(function*() {
      yield* setClock()
      const color = { ...byLooking, question: "¿Qué color?" }
      // The one of the line CTO comes first in the list
      const line = yield* ask({ ...color, case: "El fondo." }, lineCto("app"))
      const own = "2026-12-23-que-color-2"
      expect(yield* ask({ ...color, case: "El botón de cobrar." })).toEqual({ id: own })
      expect((yield* fileOf(`decisions/${line["id"]}.md`))!).toContain("El fondo.")
    }).pipe(Effect.provide(desk({ "decisions/2026-12-23-que-color-2.md": decisionFile({ ...byLooking, asked_by: "general-cto" }, "¿Qué color?") }))))

  it.effect("keeps what already waited for it when the general CTO corrects it, and what is left out", () =>
    Effect.gen(function*() {
      yield* setClock()
      const visual = { ...byLooking, question: "¿Qué color?" }
      const { id } = yield* ask({ ...visual, blocks: ["WEB-1"] }, lineCto("web"))
      expect(yield* ask({ ...visual, blocks: ["APP-1"] })).toEqual({ id })
      expect(yield* decision(id)).toMatchObject({ asked_by: "line-cto/web", blocks: ["WEB-1", "APP-1"] })
      yield* ask({ ...visual, case: "El botón de cobrar." })
      yield* ask({ ...visual, case: "El botón de pagar." }, lineCto("web"))
      expect(yield* decision(id)).toMatchObject({ blocks: ["WEB-1", "APP-1"] })
      // Whoever asked says that one does not wait any more
      yield* ask({ ...visual, case: "El botón de pagar.", blocks: ["WEB-1"] }, lineCto("web"))
      expect(yield* decision(id)).toMatchObject({ blocks: ["WEB-1"] })
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1"), "backlog/APP-1.md": itemFile("APP-1", { line: "app" }) }))))

  it.effect("that was answered prints the answer and asks nothing, unless it says that the owner changes it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask()
      yield* show
      yield* actOnce(answer, "only", { decision: id, option: "B", words: "Dale" })
      expect(yield* ask({ case: "Otro caso." })).toEqual({ id, answered: "B, «Dale»" })
      expect(yield* asked).toHaveLength(1)
      const again = yield* ask({ replaces: id })
      expect(again).toEqual({ id: `${id}-2` })
      expect(yield* ask({ replaces: id })).toEqual(again)
      // A correction that does not say again what it replaces does not lose it
      expect(yield* ask({ case: "Un estudio con 500 facturas." })).toEqual(again)
      expect(yield* decision(`${id}-2`)).toMatchObject({ replaces: id })
      yield* show
      yield* actOnce(answer, "only", { decision: `${id}-2`, option: "A", words: "Mejor fijo" })
      // The last word is the one that counts
      expect(yield* ask({ replaces: id })).toEqual({ id: `${id}-2`, answered: "A, «Mejor fijo»" })
      expect(yield* ask({ replaces: `${id}-2` })).toEqual({ id: `${id}-3` })
    }).pipe(Effect.provide(desk())))

  it.effect("refuses what the owner could not decide with, and leaves nothing half done", () =>
    Effect.gen(function*() {
      yield* setClock()
      const [a, b] = given.options
      const no = (more: object, as: object = cto) => refusal(askOwner, "only", { ...given, ...more }, as)
      expect(yield* no({ options: [a, { ...b, key: a!.key }] })).toBe("decision-options")
      expect(yield* no({ options: [{ ...a, sets: { account: "clave", monthly_usd: 20 } }, b] })).toBe("decision-sets")
      expect(yield* no({ question: "¿???" })).toBe("decision-question")
      expect(yield* no({ blocks: ["WEB-9"] })).toBe("no-such-item")
      expect(yield* no({ blocks: ["la web"] })).toBe("no-such-item")
      expect(yield* no({ replaces: "2026-01-01-nada" })).toBe("no-such-decision")
      expect(yield* no({ replaces: "2026-12-20-abierta" })).toBe("no-such-decision")
      expect(yield* no({ case: `La clave es sk-ant-api03-${"a1B2".repeat(20)}` })).toBe("no-key")
      expect(yield* messages).toEqual([])
      expect(yield* (yield* Store).rows("intent", { done_at: null })).toEqual([])
      expect(yield* fileOf(`decisions/${id}.md`)).toBeUndefined()
    }).pipe(Effect.provide(desk({ "decisions/2026-12-20-abierta.md": decisionFile({}, "¿Otra cosa?") }))))

  it.effect("a step of the owner has what to click and two answers, and goes back to the infrastructure CTO", () =>
    Effect.gen(function*() {
      yield* setClock()
      const step = {
        kind: "step",
        question: "¿Puedes crear la identidad que publica la página?",
        case: "En la página del proveedor entra en Equipo, luego en Identidades, y crea una con el nombre publica-facturas. Al terminar mira que diga «solo publicar».",
        options: [{ key: "A", text: "Ya está hecho", cost: "nada", recommended: true }, { key: "B", text: "Ahora no", cost: "nada" }]
      }
      // What the product is belongs to the general CTO, and what costs money at a provider to it
      for (const kind of ["product", "method", "release"]) expect(yield* refusal(askOwner, "only", { ...given, kind }, infrastructure)).toBe("only-money-or-step")

      const { id: its } = yield* ask(step, infrastructure)
      expect(yield* decision(String(its))).toMatchObject({ asked_by: "infrastructure-cto", kind: "step" })
      const item = yield* show
      expect(item["text"]).toContain("publica-facturas")
      yield* actOnce(answer, "only", { decision: its, option: "A", words: "Listo" })
      expect(yield* sent("decision.answered")).toMatchObject([{ address: "infrastructure-cto" }])
      yield* ask({ kind: "money", question: "¿Pasamos al plan que cuesta más?" }, infrastructure)
      expect(yield* asked).toHaveLength(2)
    }).pipe(Effect.provide(desk())))

  it.effect("of the supervisor goes to the general CTO when it is answered", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* ask({ kind: "money" }, supervisor)
      expect(yield* decision(id)).toMatchObject({ asked_by: "supervisor" })
      yield* show
      yield* actOnce(answer, "only", { decision: id, option: "A", words: "A" })
      expect(yield* sent("decision.answered")).toMatchObject([{ address: "general-cto" }])
    }).pipe(Effect.provide(desk())))
})

describe("a notice for the owner", () => {
  const tell = (more: object, as: object = cto) => actOnce(notifyOwner, "only", { kind: "stopped", text: "# Se detuvo el cobro\n\nEl banco no responde.\n\n## Qué cambia\n\nNada.", ...more }, as)

  it.effect("has its first line as the title, is told once, and wakes unless it is only a notice", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* tell({})).toEqual({ id: "2026-12-23-se-detuvo-el-cobro" })
      expect(yield* tell({})).toEqual({ id: "2026-12-23-se-detuvo-el-cobro" })
      yield* tell({ kind: "notice", text: "Hay copia nueva" }, supervisor)
      yield* tell({ kind: "milestone", text: "Ya se puede facturar", evidence: ["se abrió la 1: tiene fecha"] })
      expect((yield* messages).map(({ from_address, wakes }) => `${from_address} ${wakes}`).sort()).toEqual(["general-cto yes", "general-cto yes", "supervisor no"])
      const all = yield* act(inbox, "only", {})
      expect(all.map(({ text }) => text)).toEqual([
        "Trabajo detenido: Se detuvo el cobro\n\nEl banco no responde.\n\n### Qué cambia\n\nNada.",
        "Etapa terminada: Ya se puede facturar\n\nLo que lo muestra:\n\n- se abrió la 1: tiene fecha",
        "Aviso: Hay copia nueva"
      ])
    }).pipe(Effect.provide(desk())))

  it.effect("is told again when it happens again after the owner saw it, and not while it still waits", () =>
    Effect.gen(function*() {
      yield* setClock()
      const first = yield* tell({})
      yield* show
      yield* pass("6 hours")
      const again = yield* tell({})
      expect(again["id"]).toBe(`${first["id"]}-2`)
      expect(yield* tell({})).toEqual(again)
      expect(yield* messages).toHaveLength(2)
      expect(yield* act(inbox, "only", {})).toMatchObject([{ class: "notice" }])
      yield* show
      expect(yield* tell({})).toEqual({ id: `${first["id"]}-3` })
    }).pipe(Effect.provide(desk())))

  it.effect("one that was withdrawn is told", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* tell({ kind: "stopped", text: "Se detuvo\n\nEl detalle." })).toEqual({ id: "2026-12-23-se-detuvo-2" })
      expect(yield* act(inbox, "only", {})).toHaveLength(1)
    }).pipe(Effect.provide(desk({ "notices/2026-12-23-se-detuvo.md": noticeFile("stopped", "Se detuvo", { state: "withdrawn" }) }))))

  it.effect("another one with the same title is another", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* tell({})
      expect(yield* tell({ text: "Se detuvo el cobro\n\nOtra vez." })).toEqual({ id: "2026-12-23-se-detuvo-el-cobro-2" })
    }).pipe(Effect.provide(desk())))

  it.effect("refuses a notice with a key", () =>
    Effect.gen(function*() {
      yield* setClock()
      const no = (more: object, as: object = cto) => refusal(notifyOwner, "only", { kind: "notice", text: "Hola", ...more }, as)
      expect(yield* no({ text: `La clave\n\nsk-ant-api03-${"a1B2".repeat(20)}` })).toBe("no-key")
      expect(yield* messages).toEqual([])
    }).pipe(Effect.provide(desk())))
})
