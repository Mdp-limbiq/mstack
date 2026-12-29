import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../test/support/clock.ts"
import { ItemId, Time } from "../core/schema/ids.ts"
import { Store } from "../core/services/store.ts"
import { actOnce, changeRow, chat, decisionFile, desk, generalCto, itemFile, noticeFile, requestFile, teamIsThere } from "./owner-side/fixtures/desk.ts"
import { duty, session, spent } from "./owner-side/fixtures/waits.ts"
import progress from "./progress.ts"
import request from "./request.ts"

const line = Effect.map(actOnce(progress, "only", {}, { caller: chat }), (one) => one["line"] as string)
const at = (time: string) => Time.make(time)

describe("the line of progress", () => {
  it.effect("counts what moves, what ended today and what waits, by its title and in the owner's hour", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      yield* (yield* Store).transaction((tx) =>
        Effect.forEach([
          changeRow("dates", { item: ItemId.make("WEB-1") }),
          changeRow("docs", { opened_at: at("2026-12-23T11:00:00.000Z") }),
          changeRow("one", { state: "merged", ended_at: at("2026-12-23T03:30:00.000Z") }),
          // 23:30 of yesterday where the owner is
          changeRow("two", { state: "merged", ended_at: at("2026-12-23T02:30:00.000Z") }),
          changeRow("three", { state: "abandoned", ended_at: at("2026-12-23T11:00:00.000Z") })
        ], (row) => tx.insert("change", row))
      )
      expect(yield* line).toBe(
        "En marcha: 3 (La fecha de cada factura, documentos del proyecto, Cobrar con tarjeta)" +
          " · Terminado hoy: 1" +
          " · Espera por ti: 2 (Qué precio tiene el plan, Avisar por correo)"
      )
    }).pipe(Effect.provide(desk({
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "2026-12-20-fechas" }, "La fecha de cada factura"),
      "backlog/WEB-2.md": itemFile("WEB-2", { request: "2026-12-21-parado", state: "blocked", blocked_by: "la clave del banco" }),
      // Its change is there already
      "requests/2026-12-20-fechas.md": requestFile({ state: "taken", items: ["WEB-1"] }, "x", "Fechas"),
      "requests/2026-12-21-parado.md": requestFile({ state: "taken", items: ["WEB-2"] }, "x", "Banco"),
      "requests/2026-12-22-tarjeta.md": requestFile({ state: "confirmed" }, "x", "Cobrar con tarjeta"),
      "requests/2026-12-23-correo.md": requestFile({}, "x", "Avisar por correo"),
      "decisions/2026-12-20-precio.md": decisionFile()
    }))))

  it.effect("counts a finished request by title until it is returned or accepted", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      const id = "2026-12-20-fechas"
      const waiting = "En marcha: 0 · Terminado hoy: 0 · Espera por ti: 1 (probar «Facturas con fecha»)"
      expect(yield* line).toBe(waiting)
      yield* actOnce(request, "return", { id, tried: "Falta la fecha" })
      expect(yield* line).toBe("En marcha: 1 (Facturas con fecha) · Terminado hoy: 0 · Espera por ti: 0")
      yield* actOnce(request, "done", { id }, { caller: generalCto })
      expect(yield* line).toBe(waiting)
      yield* actOnce(request, "accept", { id })
      expect(yield* line).toBe("En marcha: 0 · Terminado hoy: 0 · Espera por ti: 0")
    }).pipe(Effect.provide(desk({
      "requests/2026-12-20-fechas.md": requestFile({ state: "done", items: ["WEB-1"] }),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "2026-12-20-fechas", state: "done" })
    }))))

  it.effect("says that the team never started, that it does not answer, and what stopped", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* line).toContain(" · Detenido: el equipo todavía no ha arrancado; Se detuvo el cobro")
      yield* teamIsThere("2026-12-23T11:58:00.000Z")
      expect(yield* line).toContain("Detenido: el equipo no responde desde las 08:58; Se detuvo el cobro")
      yield* teamIsThere("2026-12-22T11:58:00.000Z")
      expect(yield* line).toContain("el equipo no responde desde el 22 de diciembre a las 08:58")
    }).pipe(Effect.provide(desk({ "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro") }))))

  it.effect("gives the team that is down apart from the line, and nothing when it is there", () =>
    Effect.gen(function*() {
      yield* setClock()
      const down = Effect.map(actOnce(progress, "only", {}, { caller: chat }), (one) => one["team_down"])
      expect(yield* down).toBe("el equipo todavía no ha arrancado")
      yield* teamIsThere("2026-12-23T11:58:00.000Z")
      expect(yield* down).toBe("el equipo no responde desde las 08:58")
      yield* teamIsThere()
      expect(yield* down).toBeUndefined()
    }).pipe(Effect.provide(desk({ "notices/2026-12-22-parado.md": noticeFile("stopped", "el equipo no responde desde ayer") }))))

  it.effect("says who waits for quota and until when, or that no hour is known", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      yield* (yield* Store).transaction((tx) => tx.insert("change", changeRow("dates", { item: ItemId.make("WEB-1") })))
      yield* duty("write", "dates", "writer/dates", { waits_for: "account" })
      yield* session("writer/dates", "main")
      // Its account has all its places in use, and that is not the end of its quota
      yield* spent("main", { state: "open" })
      expect(yield* line).toMatch(/ · Esperan su turno en la cuenta: escritor de «La fecha de cada factura»$/)
      expect(yield* line).not.toContain("cupo")
      yield* spent("main", { resets_at: at("2026-12-23T17:00:00.000Z") })
      expect(yield* line).not.toContain("su turno")
      expect(yield* line).toContain(" · Esperan cupo: escritor de «La fecha de cada factura», hasta las 14:00")
      yield* spent("main", { next_try_at: at("2026-12-23T12:30:00.000Z") })
      expect(yield* line).toContain("escritor de «La fecha de cada factura», sin hora conocida, se vuelve a probar a las 09:30")
      // What it was about ended, and its row is still there
      yield* (yield* Store).transaction((tx) => tx.update("change", {}, { state: "merged", ended_at: at("2026-12-23T11:00:00.000Z") }))
      expect(yield* line).not.toContain("Esperan cupo")
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep" }, "La fecha de cada factura") }))))
})
