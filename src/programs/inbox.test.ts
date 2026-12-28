import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../test/support/clock.ts"
import { Store } from "../core/services/store.ts"
import inbox from "./inbox.ts"
import request from "./request.ts"
import {
  act,
  actOnce,
  chat,
  decisionFile,
  desk,
  generalCto,
  itemFile,
  noticeFile,
  read,
  refusal,
  requestFile,
  teamIsThere
} from "./owner-side/fixtures/desk.ts"

const marks = Effect.map(act(inbox, "only", {}), (all) => all.map(({ mark }) => (mark as string).split("@")[0]))

describe("the inbox", () => {
  it.effect("has one decision, what is finished, the notices and the drafts, in that order", () =>
    Effect.gen(function*() {
      yield* setClock()
      const all = yield* act(inbox, "only", {})
      expect(yield* marks).toEqual([
        "decision/2026-12-21-frena-mas",
        "request/2026-12-10-terminado",
        "notice/2026-12-22-parado",
        "notice/2026-12-20-etapa",
        "notice/2026-12-19-aviso",
        "request/2026-12-18-borrador"
      ])
      expect(all[0]).toMatchObject({ project: "facturas", class: "decision", more: 1, question: "¿Qué precio tiene el plan?" })
      expect(all[1]!["next"]).toBe("mstack request accept|return 2026-12-10-terminado")
    }).pipe(Effect.provide(desk({
      "decisions/2026-12-11-vieja.md": decisionFile(),
      // Another item waits for the one that it blocks
      "decisions/2026-12-21-frena-mas.md": decisionFile({ blocks: ["WEB-1"] }),
      "decisions/2026-12-12-respondida.md": decisionFile({ state: "withdrawn" }),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep" }),
      "backlog/WEB-2.md": itemFile("WEB-2", { request: "upkeep", after: ["WEB-1"] }),
      "requests/2026-12-10-terminado.md": requestFile({ state: "done", items: ["WEB-1"], evidence: ["se abrió: tiene fecha"] }),
      "requests/2026-12-18-borrador.md": requestFile(),
      "requests/2026-12-17-en-marcha.md": requestFile({ state: "taken", items: ["WEB-1"] }),
      "notices/2026-12-19-aviso.md": noticeFile("notice", "Un aviso"),
      "notices/2026-12-20-etapa.md": noticeFile("milestone", "Se puede facturar", { evidence: ["salió con fecha"] }),
      "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro")
    }))))

  it.effect("says a decision whole, in the owner's language, with the recommended option first", () =>
    Effect.gen(function*() {
      yield* setClock()
      const [one] = yield* act(inbox, "only", {})
      expect(one!["text"]).toBe(
        "¿Qué precio tiene el plan?\n\n" +
          "Un estudio con 300 facturas al mes.\n\n" +
          "B. (recomiendo) Un precio por factura. Costo: USD 20 al mes.\n" +
          "A. Un precio fijo. Costo: nada."
      )
      expect(one!["next"]).toBe("mstack answer 2026-12-20-precio --option <A|B|other>")
    }).pipe(Effect.provide(desk({ "decisions/2026-12-20-precio.md": decisionFile() }))))

  it.effect("says what a program will do with an option, whatever its words are", () =>
    Effect.gen(function*() {
      yield* setClock()
      const [one] = yield* act(inbox, "only", {})
      expect(one!["text"]).toContain("A. Seguir igual. Costo: nada. Deja el proyecto en el nivel `product`.")
    }).pipe(Effect.provide(desk({
      "decisions/2026-12-20-nivel.md": decisionFile({
        options: [{ key: "A", text: "Seguir igual", cost: "nada", sets: { level: "product" } }, { key: "B", text: "Esperar", cost: "nada", recommended: true }]
      })
    }))))

  it.effect("says a draft with its limit, and a new limit with the one that holds until then", () =>
    Effect.gen(function*() {
      yield* setClock()
      const [change, draft] = yield* act(inbox, "only", {})
      expect(draft!["text"]).toBe(
        "Este pedido espera tu confirmación. Nadie trabaja en él hasta que digas que sí.\n\n" +
          "Quiero facturas con fecha.\n\n" +
          "Límite: se detiene cuando se haya usado el 50 % de la semana del plan, y sigue cuando la semana empiece de nuevo."
      )
      expect(change!["text"]).toBe(
        "El pedido «Facturas con fecha» tiene un límite nuevo que espera tu confirmación.\n\n" +
          "Límite nuevo: no trabaja entre las 22:00 y las 8:00.\n\n" +
          "Hoy no tiene límite."
      )
    }).pipe(Effect.provide(desk({
      "requests/2026-12-18-uno.md": requestFile({ state: "confirmed", limit_draft: { ...limit, not_between: ["22:00", "08:00"] } }),
      "requests/2026-12-19-dos.md": requestFile({ limit: { ...limit, until_used_percent: 50 } })
    }))))

  it.effect("says since when a text or a limit waits for the owner, and not the day of its name", () =>
    Effect.gen(function*() {
      const at = (hour: string) => `2026-12-23T${hour}:00.000Z`
      const since = Effect.map(act(inbox, "only", {}), (all) => all.map((one) => one["since"] as string))
      const draft = (given: object) => actOnce(request, "draft", given)

      yield* setClock(at("09:10"))
      yield* draft({ text: "Facturas" })
      yield* setClock(at("09:20"))
      const { hash, id } = yield* draft({ text: "Facturas\n\nCon fecha" })
      yield* setClock(at("09:30"))
      expect(yield* since).toEqual([at("09:10"), at("09:20")])

      yield* actOnce(request, "confirm", { id, text: hash })
      yield* setClock(at("10:00"))
      const night = { words: "de noche no", not_between: ["22:00", "08:00"] }
      yield* draft({ id, text: "", limit: night })
      // Taking it changes the record, and not what waits for the owner
      yield* setClock(at("11:00"))
      yield* actOnce(request, "take", { id, items: ["WEB-1"] }, { caller: generalCto })
      expect(yield* since).toEqual([at("09:10"), at("10:00")])
      yield* setClock(at("11:30"))
      yield* draft({ id, text: "", limit: { words: "ni de tarde", not_between: ["13:00", "08:00"] } })
      expect(yield* since).toEqual([at("09:10"), at("11:30")])
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1") }))))

  it.effect("says no hour that did not come yet of what no message says", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T09:00:00.000Z")
      expect((yield* act(inbox, "only", {})).map((one) => one["since"])).toEqual(["2026-12-22T12:00:00.000Z", "2026-12-23T09:00:00.000Z"])
    }).pipe(Effect.provide(desk({
      "requests/2026-12-22-ayer.md": requestFile(),
      "requests/2026-12-23-hoy.md": requestFile()
    }))))

  it.effect("is short words for who reads it in a shell, and says when nothing waits", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* read(inbox, "only", {})).toBe("Nothing waits for the owner.\n")
    }).pipe(Effect.provide(desk())))

})

const limit = { words: "así", not_between: null, until_used_percent: null, time_zone: "America/Argentina/Buenos_Aires" }

describe("what was shown", () => {
  const files = { "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro") }

  it.effect("leaves the inbox and the progress count and is recorded only once", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      const [one] = yield* act(inbox, "only", {})
      const [said] = yield* act(inbox, "only", { shown: one!["mark"] })
      expect(said).toEqual({ progress: "En marcha: 0 · Terminado hoy: 0 · Espera por ti: 0" })
      expect(yield* act(inbox, "only", {})).toEqual([])
      yield* act(inbox, "only", { shown: one!["mark"] })
      expect(yield* (yield* Store).rows("shown")).toHaveLength(1)
    }).pipe(Effect.provide(desk(files))))

  it.effect("text-changed: a mark of what it said before, or of nothing", () =>
    Effect.gen(function*() {
      yield* setClock()
      const old = "0".repeat(16)
      expect(yield* refusal(inbox, "only", { shown: `notice/2026-12-22-parado@${old}` })).toBe("text-changed")
      expect(yield* refusal(inbox, "only", { shown: `decision/2026-01-01-nada@${old}` })).toBe("text-changed")
      expect(yield* (yield* Store).rows("shown")).toEqual([])
    }).pipe(Effect.provide(desk(files))))

  it.effect("not-registered: a chat that is not the one of the project may read, and shows nothing", () =>
    Effect.gen(function*() {
      yield* setClock()
      const [one] = yield* act(inbox, "only", {}, { caller: chat })
      expect(yield* refusal(inbox, "only", { shown: one!["mark"] }, { caller: chat })).toBe("not-registered")
      expect(yield* refusal(inbox, "only", { shown: one!["mark"] }, { caller: { _tag: "Service" } })).toBe("not-registered")
    }).pipe(Effect.provide(desk(files))))
})
