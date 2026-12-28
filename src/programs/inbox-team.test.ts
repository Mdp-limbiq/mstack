import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock } from "../../test/support/clock.ts"
import { Address } from "../core/schema/address.ts"
import { ChangeName } from "../core/schema/ids.ts"
import type { Uuid } from "../core/schema/ids.ts"
import { Records } from "../core/services/records.ts"
import { Store } from "../core/services/store.ts"
import inbox from "./inbox.ts"
import { act, actOnce, chat, controller, decisionFile, desk, generalCto, itemFile, noticeFile, read, refusal, requestFile } from "./owner-side/fixtures/desk.ts"
import { asks, layerTeamDuties, openAgain, passUp, says } from "./owner-side/fixtures/team.ts"
import record from "./record.ts"
import send from "./send.ts"

const all = act(inbox, "only", {})
const marks = Effect.map(all, (its) => its.map(({ mark }) => (mark as string).split("@")[0]))
const show = (mark: string) => act(inbox, "only", { shown: mark })
/** The controller answers the general CTO, with the command that the inbox gave. */
const sendReply = (message: Uuid, text: string) =>
  actOnce(send, "only", { address: Address.make("general-cto"), reply_to: message, text })
const answered = { state: "answered", asked_by: "general-cto", answer: { key: "A", at: "2026-12-23T11:00:00.000Z", words: "La A" } }
const confirmed = requestFile({ state: "confirmed" })
const request = "2026-12-20-facturas"
const withDuties = (files: Readonly<Record<string, string>> = {}) => Layer.provideMerge(layerTeamDuties, desk(files))

describe("what the team could not do", () => {
  it.effect("reaches the chat after three attempts, stays there once it was shown, and leaves when it is given again", () =>
    Effect.gen(function*() {
      yield* setClock()
      const message = yield* passUp(request)
      const [item] = yield* all
      expect(item).toMatchObject({ class: "team", since: "2026-12-23T12:00:00.000Z", next: `mstack send general-cto --reply-to ${message}` })
      expect(item!["text"]).toBe(
        "El equipo no pudo terminar esto: repartir el pedido en partes («Facturas con fecha»).\n\n" +
          "Lo tenía el director técnico. Está detenido hasta que se le diga qué hacer distinto.\n\n" +
          "Lo que se intentó:\n\n- el director técnico recibió el encargo y terminó su turno sin hacerlo\n- recordatorio 1: pasó lo mismo\n- recordatorio 2: pasó lo mismo"
      )
      expect((yield* show(item!["mark"]))[0]).toHaveProperty("progress")
      expect(yield* marks).toEqual([`duty/${message}`])

      yield* sendReply(message, "Haz solo el primero de los dos")
      expect(yield* all).toEqual([])
      expect(yield* (yield* Store).rows("duty_state")).toMatchObject([{ given: 1, attempt: 0, passed_to: null }])

      // Three more attempts that did nothing: it is another message, and only that one waits
      yield* pass("1 hour")
      const again = yield* passUp(request)
      expect(yield* marks).toEqual([`duty/${again}`])
    }).pipe(Effect.provide(withDuties({ [`requests/${request}.md`]: confirmed }))))

  it.effect("leaves when it was done, although its row still says who has it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const [first, second] = [yield* passUp("2026-12-20-iva"), yield* passUp("2026-12-21-fecha")]
      expect(yield* marks).toEqual([`duty/${first}`, `duty/${second}`])
      expect((yield* all)[0]!["text"]).toContain("aplicar tu respuesta («Con impuestos»)")
      yield* openAgain("WEB-001")
      expect(yield* (yield* Store).rows("duty_state", { passed_to: Address.make("controller") })).toHaveLength(2)
      expect(yield* marks).toEqual([`duty/${second}`])
    }).pipe(Effect.provide(withDuties({
      "decisions/2026-12-20-iva.md": decisionFile({ ...answered, blocks: ["WEB-001"] }, "¿Con impuestos?"),
      "backlog/WEB-001.md": itemFile("WEB-001", { state: "blocked", request: "upkeep", blocked_by: "2026-12-20-iva" }),
      "decisions/2026-12-21-fecha.md": decisionFile({ ...answered, blocks: ["WEB-002"] }, "¿Con fecha?"),
      "backlog/WEB-002.md": itemFile("WEB-002", { state: "blocked", request: "upkeep", blocked_by: "2026-12-21-fecha" })
    }))))

  it.effect("a duty that the general CTO did not direct either is answered to who owes it, and not to the general CTO", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const next = "mstack send reviewer/web-1 --reply-to 4dd309df-009e-5800-ac71-85265ed4d665"
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          yield* tx.insert("change", {
            name: ChangeName.make("web-1"),
            item: null,
            line: "web" as never,
            kind: "fix",
            writer: Address.make("writer/web-1"),
            opened_base: "a".repeat(40) as never,
            into: null,
            swarm: false,
            state: "open",
            touches: [],
            opened_at: "2026-12-23T11:00:00.000Z" as never,
            ended_at: null
          })
          yield* tx.insert("duty_state", {
            duty: "review:web-1:reviewer/web-1" as never,
            revision: "0".repeat(64) as never,
            since: "2026-12-23T11:00:00.000Z" as never,
            given: 0,
            attempt: 6,
            waits_for: "cto",
            waits_since: "2026-12-23T11:00:00.000Z" as never,
            passed_to: Address.make("controller")
          })
          yield* tx.send({
            kind: "duty.escalated",
            id: "4dd309df-009e-5800-ac71-85265ed4d665" as Uuid,
            from: "supervisor",
            to: Address.make("controller"),
            subject: "web-1",
            body: { owed: "revisarlo", by: "general-cto", attempts: ["nada"], again: next }
          })
        })
      )
      expect(yield* all).toMatchObject([{ class: "team", next }])
    }).pipe(Effect.provide(desk())))

  it.effect("goes after the decision and before the rest", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* says("question", "¿El plan nuevo ya se anunció?")
      expect((yield* all).map((one) => one["class"])).toEqual(["decision", "team", "request-done", "notice"])
    }).pipe(Effect.provide(desk({
      "decisions/2026-12-20-precio.md": decisionFile(),
      "requests/2026-12-10-terminado.md": requestFile({ state: "done", evidence: ["se abrió: tiene fecha"] }),
      "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro")
    }))))
})

describe("what the team answered or asks", () => {
  it.effect("an answer comes with what was asked, and is closed by its mark", () =>
    Effect.gen(function*() {
      yield* setClock()
      const question = yield* asks("¿Cuándo sale el PDF?")
      yield* says("reply", "Con la próxima versión.", question)
      const [item] = yield* all
      expect(item!["text"]).toBe("Se le preguntó al equipo:\n\n¿Cuándo sale el PDF?\n\nEl equipo respondió:\n\nCon la próxima versión.")
      expect(item!["next"]).toBe(`mstack inbox --shown ${item!["mark"]}`)
      expect(yield* read(inbox, "only", {})).toContain("El equipo respondió:")
      yield* show(item!["mark"])
      expect(yield* all).toEqual([])
    }).pipe(Effect.provide(desk())))

  it.effect("a question stays until it is answered", () =>
    Effect.gen(function*() {
      yield* setClock()
      const question = yield* says("question", "¿El plan nuevo ya se anunció?")
      const [item] = yield* all
      expect(item).toMatchObject({ text: "El equipo pregunta:\n\n¿El plan nuevo ya se anunció?", next: `mstack send general-cto --reply-to ${question}` })
      yield* show(item!["mark"])
      expect(yield* all).toHaveLength(1)
      yield* sendReply(question, "Todavía no")
      expect(yield* all).toEqual([])
    }).pipe(Effect.provide(withDuties())))

  const classifications = [
    ["2026-12-20-ayuda", "Tamaño: 1 (texto de ayuda) | Riesgo: bajo (molestia sin pérdida) | Incertidumbre: resuelta"],
    ["2026-12-21-fecha", "Tamaño: 1 (vista previa con fecha local) | Riesgo: medio (puede dejar de abrirse) | Incertidumbre: resuelta"],
    ["2026-12-22-cobro", "Tamaño: 1 (cobrar una factura sin duplicados) | Riesgo: alto (dinero) | Incertidumbre: probar el reintento tras un corte"]
  ] as const

  it.effect("records and hands the Controller one unchanged classification line per request", () =>
    Effect.gen(function*() {
      yield* setClock()
      const records = yield* Records
      const store = yield* Store
      for (const [subject, line] of classifications) {
        const handoff = `${subject}\n${line}`
        yield* actOnce(record, "log", { subject, decision: line, why: "Es lo que el cliente puede usar por separado.", evidence: `requests/${subject}.md` }, { caller: generalCto })
        const { id } = yield* actOnce(send, "only", { address: Address.make("controller"), text: handoff }, { caller: generalCto })
        const [shown] = yield* all
        expect(shown).toMatchObject({ text: `El equipo pregunta:\n\n${handoff}`, next: `mstack send general-cto --reply-to ${id}` })
        yield* show(shown!["mark"])
        expect(yield* all).toHaveLength(1)
        const reply = yield* sendReply(id, "Mostrado sin cambios.")
        expect(yield* store.row("outbox", { message: reply.id })).toMatchObject({ address: "general-cto", reply_to: id, kind: "reply" })
        expect(yield* all).toEqual([])
      }
      expect((yield* records.decisionLog).map(({ subject, decision }) => [subject, decision])).toEqual(classifications)
    }).pipe(Effect.provide(withDuties(Object.fromEntries(classifications.map(([id]) => [`requests/${id}.md`, confirmed]))))))

  // So `stop-not-yours` never comes back from a server, and the owner needs no text for it: see `owner-text/es/inbox.test.ts`
  it.effect("the owner's side may stop whoever works for it, and is never told that it stops nobody", () =>
    Effect.gen(function*() {
      yield* setClock()
      for (const caller of [controller, { _tag: "Owner", inputIsTerminal: true } as const]) {
        const stop = { address: Address.make("general-cto"), stop: true, text: "Espera" }
        expect(yield* actOnce(send, "only", stop, { caller })).toMatchObject({ to: "general-cto" })
        expect(yield* refusal(send, "only", { ...stop, address: Address.make("controller") }, { caller })).toBe("not-your-address")
        expect(yield* refusal(send, "only", { ...stop, address: Address.make("writer/nada") }, { caller })).toBe("no-such-address")
      }
    }).pipe(Effect.provide(desk())))

  it.effect("text-changed and not-registered: a mark of nothing, of another kind, or from another chat", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* says("reply", "Con la próxima versión.")
      const mark = (yield* all)[0]!["mark"] as string
      const no = (shown: string, as: object = {}) => refusal(inbox, "only", { shown }, as)
      expect(yield* no(mark.replace("reply/", "question/"))).toBe("text-changed")
      expect(yield* no(mark.replace(/@.*/, `@${"0".repeat(16)}`))).toBe("text-changed")
      expect(yield* no(`reply/nada@${"0".repeat(16)}`)).toBe("text-changed")
      expect(yield* no(`other/nada@${"0".repeat(16)}`)).toBe("text-changed")
      expect(yield* no(mark, { caller: chat })).toBe("not-registered")
      expect(yield* (yield* Store).rows("shown")).toEqual([])
    }).pipe(Effect.provide(desk())))
})
