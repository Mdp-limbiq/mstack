import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs"
import { setClock } from "../../test/support/clock.ts"
import { startingRecords } from "../../test/support/world.ts"
import { stageText, targetText } from "../core/architectures/fixtures/method.ts"
import { askFile, sheetFile } from "../core/product/fixtures/files.ts"
import { status as statusContract } from "../core/program/contracts/status.ts"
import { dutyKinds, WaitsFor } from "../core/schema/duties.ts"
import { Address } from "../core/schema/address.ts"
import { printYaml } from "../core/schema/codec.ts"
import { ChangeName } from "../core/schema/ids.ts"
import { measureRows } from "../core/schema/records/measure.ts"
import { Stage } from "../core/schema/stages.ts"
import { Store } from "../core/services/store.ts"
import text from "../owner-text/es/board.ts"
import progressText from "../owner-text/es/progress.ts"
import { asking, at, atWork, changes, files, inStage, office } from "./board-page/fixtures/office.ts"
import { escaped } from "./board-page/html.ts"
import { act, actOnce, chat, controller, decisionFile, generalCto, itemFile, noticeFile, read, refusal, requestFile, teamIsThere } from "./owner-side/fixtures/desk.ts"
import { duty, inLine, session, spent } from "./owner-side/fixtures/waits.ts"
import board from "./board.ts"
import inbox from "./inbox.ts"
import progress from "./progress.ts"
import status from "./status.ts"

const unescaped = (one: string) =>
  one.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&quot;", "\"").replaceAll("&#39;", "'").replaceAll("&#96;", "`").replaceAll("&amp;", "&")

const written = Effect.gen(function*() {
  const { path } = yield* asking(actOnce(board, "only", {}))
  return { path: path as string, page: readFileSync(path as string, "utf8") }
})
/** The lines of `status` that the page has, in its order. */
const linesOf = (page: string) => [...page.matchAll(/ data-line="([^"]*)"/g)].map(([, one]) => unescaped(one!))
const rowOf = (page: string, line: string) =>
  new RegExp(` data-line="${escaped(line).replaceAll(/[.*+?^${}()|[\]\\]/g, "\\$&")}">(.*)</li>`).exec(page)?.[1]?.replaceAll(/<[^>]*>/g, "|") ?? ""
const sectionOf = (page: string, name: string) => page.split(`<section class="${name}">`)[1]?.split("</section>")[0] ?? ""

describe("the page says the same as `status`", () => {
  it.effect("has one row for each of its lines, with its state, its wait and its hours", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* atWork
      const lines = yield* act(status, "only", {})
      const { page } = yield* written
      expect(linesOf(page).sort()).toEqual(lines.map(({ about, subject }) => `${about} ${subject}`).sort())
      expect(new Set(lines.map(({ about }) => about))).toEqual(new Set(["request", "change", "queue", "check", "duty", "account", "session", "item", "next"]))

      expect(rowOf(page, "request 2026-12-20-fechas")).toBe("|Facturas con fecha de vencimiento||Pedido en curso.|")
      expect(rowOf(page, "change dates")).toBe("|Mostrar la fecha de vencimiento en la lista||En pruebas automáticas, desde las 07:30.|")
      expect(rowOf(page, "change stuck")).toBe("|Documentos del proyecto||Se está escribiendo, desde las 07:30, le toca a: escritor.|")
      expect(rowOf(page, "queue b-0001")).toBe("|Lo aprobado que entra al producto||Juntos fallaron, así que entran de a uno, desde las 07:30.|")
      expect(rowOf(page, "check cccccccccccc")).toBe("|Pruebas del producto||Corren las pruebas rápidas, desde las 07:30.|")
      expect(rowOf(page, "duty write dates")).toBe(
        "|Mostrar la fecha de vencimiento en la lista||Escribirlo, espera cupo (cuenta main), desde las 08:30, hasta las 14:00.|"
      )
      expect(rowOf(page, "duty write stuck")).toBe(
        "|Documentos del proyecto||Escribirlo, se intentó varias veces y no salió, ahora lo ve: responsable de área, desde las 08:00.|"
      )
      expect(rowOf(page, "account main")).toBe("|Cuenta main||Sin cupo, hasta las 14:00.|")
      expect(rowOf(page, "session general-cto")).toBe("|Director técnico||Está trabajando.|")
      expect(rowOf(page, "session writer/stuck")).toBe("|Escritor · Documentos del proyecto||Espera un resultado para seguir.|")
      expect(rowOf(page, "item WEB-3")).toBe("|Avisar antes de que venza una factura||Va después de «Mostrar la fecha de vencimiento en la lista».|")
      expect(rowOf(page, "item WEB-5")).toBe("|Conectar la cuenta del banco||Espera por: la clave del banco.|")
      expect(rowOf(page, "item WEB-6")).toBe(
        "|Página de precios||Espera tu respuesta a «¿Qué precio tiene el plan?», desde el 21 de diciembre a las 09:00.|"
      )
      expect(rowOf(page, "next WEB-4")).toBe("|Ordenar la lista por cliente||Listo para empezar.|")
    }).pipe(Effect.provide(office(files, changes))))

  it.effect("has the line of progress as the chat gives it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* atWork
      const { line } = yield* actOnce(progress, "only", {})
      expect((yield* written).page).toContain(`<p class="progress">${escaped(line)}</p>`)
    }).pipe(Effect.provide(office(files, changes))))

  it.effect("shows a recent approval once, dated, outside the work in progress", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page } = yield* written
      expect(page.match(/production/g)).toHaveLength(1)
      expect(page).toContain("production, la aprobaste el 2026-12-23. Esta versión de mstack no la envía")
      expect(sectionOf(page, "moves")).not.toContain("production")
      expect(linesOf(page)).not.toContain("release 2026-12-23-production")
      yield* setClock("2026-12-24T12:00:00.000Z")
      expect((yield* written).page).not.toContain("production")
    }).pipe(Effect.provide(office({
      "infrastructure/releases/2026-12-23-production.md": `---\n${printYaml({
        format: "2.0", rev: 2, state: "approved", environment: "production", destructive: false,
        shown: "b".repeat(40), head: null, approved_at: at, result: null, health: null, log: null
      })}---\n`
    }))))

  it.effect("changes with it: what ended is not there the next time", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* duty("write", "dates", "writer/dates", { waits_for: "memory" })
      yield* (yield* Store).transaction((tx) => tx.insert("change", inStage("dates", "writing", null).facts.change))
      const first = yield* written
      expect(linesOf(first.page)).toContain("duty write dates")
      yield* (yield* Store).transaction((tx) => tx.update("duty_state", {}, { waits_for: null, waits_since: null }))
      const second = yield* written
      expect(second.path).toBe(first.path)
      expect(linesOf(second.page)).not.toContain("duty write dates")
    }).pipe(Effect.provide(office())))

  it("knows each phrase of `status` in the owner's language", () => {
    for (const reason of WaitsFor.literals) expect(text.waits(reason), reason).toBeDefined()
    for (const stage of Stage.literals) expect(text.stage(stage)).not.toBe(stage)
    for (const kind of Object.keys(dutyKinds)) expect(text.duty(kind)).not.toBe(kind)
    for (const state of ["draft", "confirmed", "taken", "done"]) expect(text.request(state)).not.toBe(state)
    for (const state of ["building", "checking", "publishing", "one by one"]) expect(text.batchState(state)).not.toBe(state)
    for (const state of ["starting", "busy", "waiting inside a tool", "waiting"]) expect(text.session(state)).not.toBe(state)
    for (const state of ["open", "spent", "unknown"]) expect(text.accountState(state)).not.toBe(state)
    for (const says of [text.credential("DATABASE_URL"), text.credentialPassed, text.pushKey, text.pushKeyMissing]) expect(says).not.toBe("")
    for (const state of ["nothing yet", "not near", "near", "full"]) expect(text.reached(state)).not.toBe(state)
    for (const state of ["pending", "approved", "running", "failed"]) expect(text.release(state)).not.toBe(state)
    expect(statusContract.forms.only.output.fields.about.literals).toHaveLength(15)
  })

  it.effect("says where the system is, and how near its measure is to the next stage", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page } = yield* written
      expect(rowOf(page, "stage 1-launch")).toBe("|Fase 1-launch||One firm, in one place.|")
      expect(rowOf(page, "trigger 1-launch/writes")).toBe("|Medida «writes»||Cerca del límite, hay que preparar la fase que sigue, último valor 45 per second, hoy a las 07:30.|")
      expect(yield* act(status, "only", {})).toMatchObject([
        { about: "stage", text: "stage 1-launch: current, One firm, in one place" },
        { about: "trigger", text: expect.stringContaining("trigger 1-launch/writes: near, 45 per second, of db-writes, near when over 40 and full when over 60") }
      ])
    }).pipe(Effect.provide(office({
      "architecture/target.md": targetText({ rev: 1, from: "2026-12-20-target", stage: "1-launch" }, { Inventory: "Nobody gave one." }),
      "architecture/stages/1-launch.md": stageText(1, { rev: 1, from: "2026-12-20-first", state: "current" }, { Inventory: "Nobody gave one." }),
      "infrastructure/measures.tsv": measureRows.printAll([{ at, measure: "db-writes", value: 45, unit: "per second" }])
    }))))

  it.effect("says of the ones that wait for a place that they do, and not that the quota ended", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* atWork
      yield* spent("main", { state: "open" })
      yield* inLine("serve", 3, "memory", "the computer is short of memory")
      yield* inLine("check", 5, "check slot", "the checks of catalogo are running")
      yield* inLine("session", 3, "account", "main has 1 at work, and it takes 1 at once", { account: "main", address: "reviewer/stuck" })
      yield* (yield* Store).transaction((tx) =>
        tx.insert("serve", {
          change: ChangeName.make("dates"), side: "change", state: "wanted", commit: null, unsaved: null, port_base: null, pid: null, pid_started_at: null,
          log_path: null, asked_by: Address.make("writer/dates"), asked_at: tx.at, ready_at: null, ended_at: null, end_reason: null
        }))
      const { page } = yield* written
      expect(rowOf(page, "duty write dates")).toBe("|Mostrar la fecha de vencimiento en la lista||Escribirlo, espera su turno (cuenta main), desde las 08:30.|")
      expect(rowOf(page, "product dates")).toBe("|Mostrar la fecha de vencimiento en la lista||Su producto todavía no arrancó, espera a que esta computadora tenga memoria libre, desde las 08:30.|")
      expect(rowOf(page, "check full checks")).toBe("|Pruebas del producto||Pruebas que todavía no empezaron, espera su turno para las pruebas, desde las 08:30.|")
      expect(rowOf(page, "session reviewer/stuck")).toBe("|Revisor · Documentos del proyecto||Todavía no empezó, espera su turno (cuenta main), desde las 08:30.|")
      expect(page).not.toMatch(/cupo/i)
    }).pipe(Effect.provide(office(files, changes))))

  it.effect("has all the waits of `status`, whatever each one is", () =>
    Effect.gen(function*() {
      yield* setClock()
      for (const [at, waits_for] of WaitsFor.literals.entries()) {
        yield* duty("answer", `2026-12-23-duda-${at}`, "line-cto/web", { waits_for })
      }
      const lines = yield* act(status, "only", {})
      const { page } = yield* written
      const says = lines.filter(({ about }) => about === "duty").map(({ subject }) => rowOf(page, `duty ${subject}`))
      expect(says).toHaveLength(WaitsFor.literals.length)
      expect(new Set(says).size).toBe(WaitsFor.literals.length)
      // The phrases of `status` are in English, and none of them came out as it was
      for (const one of says) expect(one).not.toContain("espera por: ")
    }).pipe(Effect.provide(office())))
})

const color = "2026-12-21-color"
const answered = { state: "answered", answer: { key: "A", at: "2026-12-23T11:00:00.000Z", words: "La A" } }
/** What the page says of an item, and what `status` says that it waits for. */
const item = (id: string) =>
  Effect.gen(function*() {
    yield* setClock()
    const line = (yield* act(status, "only", {})).find(({ subject }) => subject === id)
    const { page } = yield* written
    return { waits: line?.["waits_for"] as string | undefined, row: rowOf(page, `item ${id}`), stopped: sectionOf(page, "stopped"), waiting: sectionOf(page, "waits") }
  })

describe("an item of a request that the owner did not confirm", () => {
  it.effect("says it with the name of the request", () =>
    Effect.gen(function*() {
      expect((yield* item("WEB-1")).row).toBe("|Pintar||Espera que confirmes el pedido «Cobrar con tarjeta».|")
    }).pipe(Effect.provide(office({
      "requests/2026-12-22-pagos.md": requestFile({}, "Quiero cobrar con tarjeta.", "Cobrar con tarjeta"),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "2026-12-22-pagos" }, "Pintar")
    }))))
})

describe("an item that waits for a question", () => {
  it.effect("does not ask again for what the owner answered and nobody applied yet", () =>
    Effect.gen(function*() {
      const { row, waiting, waits } = yield* item("WEB-1")
      expect(waits).toBe(color)
      expect(row).toBe("|Pintar||Ya respondiste «¿Qué color?», falta que el equipo lo aplique.|")
      expect(waiting).toContain("Nada espera por ti.")
    }).pipe(Effect.provide(office({
      [`decisions/${color}.md`]: decisionFile(answered, "¿Qué color?"),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep", state: "blocked", blocked_by: color }, "Pintar")
    }))))

  it.effect("names a question that was taken back, and does not ask for it", () =>
    Effect.gen(function*() {
      expect((yield* item("WEB-1")).row).toBe("|Pintar||Espera por: «¿Qué color?».|")
    }).pipe(Effect.provide(office({
      [`decisions/${color}.md`]: decisionFile({ state: "withdrawn" }, "¿Qué color?"),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep", state: "blocked", blocked_by: color }, "Pintar")
    }))))

  it.effect("names its own question when the name of another one starts the same", () =>
    Effect.gen(function*() {
      const { row, waits } = yield* item("WEB-1")
      expect(waits).toBe(`the owner to answer ${color}-fondo`)
      expect(row).toContain("Espera tu respuesta a «¿Qué color tiene el fondo?»")
    }).pipe(Effect.provide(office({
      [`decisions/${color}.md`]: decisionFile({}, "¿Qué color tiene el logo?"),
      [`decisions/${color}-fondo.md`]: decisionFile({ blocks: ["WEB-1"] }, "¿Qué color tiene el fondo?"),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep" }, "Pintar el fondo")
    }))))

  it.effect("has the sentence of who blocked it whole, though it names a question", () =>
    Effect.gen(function*() {
      expect((yield* item("WEB-1")).row).toBe(`|Pintar||Espera por: la imprenta, después de ${color}.|`)
    }).pipe(Effect.provide(office({
      [`decisions/${color}.md`]: decisionFile({}, "¿Qué color?"),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep", state: "blocked", blocked_by: `la imprenta, después de ${color}` }, "Pintar")
    }))))

  it.effect("is stopped when it is blocked by another item, and not in what comes next", () =>
    Effect.gen(function*() {
      const { row, stopped } = yield* item("WEB-1")
      expect(row).toBe("|Pintar||Espera por: «Comprar la pintura».|")
      expect(stopped).toContain("Pintar")
    }).pipe(Effect.provide(office({
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "upkeep", state: "blocked", blocked_by: "WEB-2" }, "Pintar"),
      "backlog/WEB-2.md": itemFile("WEB-2", { request: "upkeep" }, "Comprar la pintura")
    }))))
})

describe("what stopped", () => {
  const stoppedOf = Effect.map(written, ({ page }) => ({ page, stopped: sectionOf(page, "stopped") }))

  it.effect("has the team first when it does not answer, with the hour of the line of progress", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere("2026-12-23T08:00:00.000Z")
      const { page, stopped } = yield* stoppedOf
      expect(page).toContain("Detenido: el equipo no responde desde las 05:00")
      expect([...stopped.matchAll(/class="title">([^<]*)</g)].map(([, one]) => one)).toEqual([
        "El equipo no responde desde las 05:00",
        "El equipo se detuvo una hora"
      ])
      expect(stopped).not.toContain("Nada está detenido.")
    }).pipe(Effect.provide(office({ "notices/2026-12-22-caida.md": noticeFile("stopped", "El equipo se detuvo una hora") }))))

  it.effect("has a team that never started", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page, stopped } = yield* stoppedOf
      expect(page).toContain("Detenido: el equipo todavía no ha arrancado")
      expect(stopped).toContain("El equipo todavía no ha arrancado")
      expect(stopped).not.toContain("Nada está detenido.")
    }).pipe(Effect.provide(office())))

  it.effect("has only the notice when the team is there, whatever the notice says", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      const { stopped } = yield* stoppedOf
      expect(stopped.match(/<li/g)).toHaveLength(1)
    }).pipe(Effect.provide(office({ "notices/2026-12-22-caida.md": noticeFile("stopped", "Se cayó la luz; el equipo no responde desde ayer") }))))

  it.effect("has no row of the team when it is there and a notice has the same words as the line", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      const { stopped } = yield* stoppedOf
      expect(stopped.match(/<li/g)).toHaveLength(1)
      expect(stopped).not.toContain("Nada avanza mientras tanto.")
    }).pipe(Effect.provide(office({ "notices/2026-12-22-caida.md": noticeFile("stopped", "el equipo no responde desde ayer") }))))

  it.effect("has the team when a question has the words of the line", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere("2026-12-23T08:00:00.000Z")
      expect((yield* stoppedOf).stopped).toContain("El equipo no responde desde las 05:00")
    }).pipe(Effect.provide(office({ "decisions/2026-12-21-sigue.md": decisionFile({}, "¿Sigue · Detenido: nada?") }))))

  it.effect("says that nobody knows when an account comes back", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* duty("write", "dates", "writer/dates", { waits_for: "account" })
      yield* (yield* Store).transaction((tx) => tx.insert("change", inStage("dates", "writing", null).facts.change))
      yield* session("writer/dates", "main")
      yield* spent("main")
      expect(rowOf((yield* written).page, "account main")).toBe("|Cuenta main||Sin cupo, sin hora conocida para volver.|")
    }).pipe(Effect.provide(office())))
})

describe("what waits for the owner, and what is over", () => {
  it.effect("has the request that asks for another limit, and not in what moves", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* actOnce(status, "only", {})).toMatchObject({ state: "taken", waits_for: "the owner to confirm another limit" })
      const { page } = yield* written
      expect(sectionOf(page, "waits")).toContain('data-line="request 2026-12-20-pagos"')
      expect(rowOf(page, "request 2026-12-20-pagos")).toContain("|Pedido con un límite nuevo por confirmar, desde el 20 de diciembre a las 09:00.|")
      expect(rowOf(page, "request 2026-12-20-pagos")).toContain("Hasta entonces sigue como está.")
      expect(sectionOf(page, "moves")).toContain("Nada está en marcha.")
    }).pipe(Effect.provide(office({
      "requests/2026-12-20-pagos.md": requestFile({
        state: "taken",
        items: ["WEB-1"],
        limit_draft: { words: "De noche no", not_between: ["22:00", "07:00"], time_zone: "America/Santiago", until_used_percent: null }
      })
    }))))

  it.effect("has the question whole, and the draft to confirm", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* atWork
      const waits = sectionOf((yield* written).page, "waits")
      expect(waits).toContain("¿Qué precio tiene el plan?")
      expect(waits).toContain("Un estudio con 300 facturas al mes.")
      expect(waits).toContain("Un precio por factura")
      expect(waits).toContain("Cobrar con tarjeta")
      expect(waits).toContain("Nadie trabaja en él hasta que digas que sí")
    }).pipe(Effect.provide(office(files, changes))))

  it.effect("shows one question and says how many more there are", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page } = yield* written
      expect(sectionOf(page, "waits")).toContain("Hay 1 pregunta más, que viene después de esta.")
    }).pipe(Effect.provide(office({
      "decisions/2026-12-20-uno.md": decisionFile({}, "¿La primera?"),
      "decisions/2026-12-21-dos.md": decisionFile({}, "¿La segunda?")
    }))))

  it.effect("has what entered in the last seven days, the newest first, and nothing older", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page } = yield* written
      const titles = [...sectionOf(page, "finished").matchAll(/class="title">([^<]*)</g)].map(([, title]) => title)
      expect(titles).toEqual(["Guardar la fecha en cada factura", "Ya se puede facturar"])
      expect(sectionOf(page, "finished")).toContain("El 22 de diciembre a las 15:00.")
      expect(sectionOf(page, "stopped")).toContain("El equipo se detuvo una hora")
    }).pipe(Effect.provide(office(files))))

  it.effect("says that there is nothing, section by section", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* teamIsThere()
      const { page } = yield* written
      expect([...page.matchAll(/class="none">([^<]*)</g)].map(([, one]) => one)).toEqual([
        "Nada espera por ti.",
        "Nada está detenido.",
        "Nada está en marcha.",
        "Nada se terminó en los últimos 7 días.",
        "No hay nada más anotado para esta etapa."
      ])
    }).pipe(Effect.provide(office())))

  it.effect("takes nothing from the chat: what woke it still waits for it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* written
      const before = yield* (yield* Store).rows("shown")
      expect(before).toEqual([])
      expect((yield* act(inbox, "only", {}, { caller: controller })).length).toBeGreaterThan(0)
    }).pipe(Effect.provide(office(files))))

  it.effect("has the rest of a long list on the page, closed", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page } = yield* written
      expect(linesOf(page)).toHaveLength(12)
      expect(page).toContain("<summary>Y 4 más</summary>")
    }).pipe(Effect.provide(office(
      Object.fromEntries(Array.from({ length: 12 }, (_, at) => [`backlog/WEB-${at + 1}.md`, itemFile(`WEB-${at + 1}`, { request: "upkeep" })]))
    ))))
})

describe("the file", () => {
  const evil = "</title><script>alert(1)</script><img src=x onerror='alert(2)'> \"&amp; `x` \u202e"

  it.effect("escapes each text that comes from a record", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* duty("write", "dates", "writer/dates", { waits_for: "memory" })
      const { page } = yield* written
      expect(page).not.toMatch(/<script|<img|onerror='/)
      expect(page).not.toContain("\u202e")
      expect(page.match(/&lt;script&gt;alert\(1\)/g)!.length).toBeGreaterThanOrEqual(4)
      expect(page).toContain("&amp;amp;")
      // Only the elements that the page writes
      const names = new Set([...page.replace(/<style>[^]*<\/style>/, "").matchAll(/<([a-z0-9]+)/g)].map(([, name]) => name))
      expect([...names].sort()).toEqual(["body", "h1", "h2", "h3", "head", "header", "html", "li", "main", "meta", "p", "section", "title", "ul"])
    }).pipe(Effect.provide(office({
      "requests/2026-12-22-malo.md": requestFile({}, evil, evil),
      "requests/2026-12-21-otro.md": requestFile({ state: "taken", items: ["WEB-1"] }, evil, evil),
      "backlog/WEB-1.md": itemFile("WEB-1", { request: "2026-12-21-otro" }, evil),
      "backlog/WEB-2.md": itemFile("WEB-2", { request: "upkeep", state: "blocked", blocked_by: evil }, evil),
      "decisions/2026-12-21-malo.md": decisionFile({ blocks: ["WEB-1"], options: [{ key: "A", text: evil, cost: evil }] }, evil)
    }, [inStage("dates", "writing", null, "WEB-1")]))))

  it.effect("opens alone, in light and dark, on a phone, and asks for nothing from outside", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { page, path } = yield* written
      expect(page.startsWith("<!doctype html>\n<html lang=\"es\">")).toBe(true)
      expect(page).toContain("width=device-width")
      expect(page).toContain("color-scheme: light dark")
      expect(page).toContain("prefers-color-scheme: dark")
      expect(page).toContain("default-src 'none'")
      expect(page).not.toMatch(/https?:|url\(|@import|<link|<script|<form|<button|<a /)
      expect(page).toContain("Así estaba el 23 de diciembre a las 09:00.")
      expect(path.endsWith("/.mstack/board/facturas.html")).toBe(true)
      expect(statSync(path).mode & 0o777).toBe(0o600)
    }).pipe(Effect.provide(office())))

  it.effect("prints its path, and leaves the page there when something could not be asked", () =>
    Effect.gen(function*() {
      yield* setClock()
      const path = (yield* asking(read(board, "only", {}, { caller: chat }))).trim()
      const before = readFileSync(path, "utf8")
      const failure = yield* Effect.flip(asking(read(board, "only", {}), "inbox"))
      expect(failure).toMatchObject({ _tag: "Unavailable" })
      expect(existsSync(path)).toBe(true)
      expect(readFileSync(path, "utf8")).toBe(before)
      expect(readdirSync(path.replace(/[^/]*$/, ""))).toHaveLength(1)
    }).pipe(Effect.provide(office())))

  it.effect("not-yours: a role reads `status`", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* refusal(board, "only", {}, { caller: generalCto })).toBe("not-yours")
    }).pipe(Effect.provide(office())))
})

describe("what goes first through the product role", () => {
  const [cenas, alergias] = ["2026-12-23-cenas", "2026-12-23-alergias"]
  const with_ = (more: Readonly<Record<string, string>>) => ({
    ...startingRecords({ lines: ["web"], started_on: "2.0" }),
    [`requests/${cenas}.md`]: requestFile({ state: "confirmed" }, "Quiero armar cenas.", "Armar las cenas"),
    "backlog/WEB-2.md": itemFile("WEB-2", { request: "upkeep", state: "blocked", blocked_by: `product/${cenas}` }, "La lista de compras"),
    ...more
  })
  const rows = Effect.gen(function*() {
    yield* setClock()
    const { page } = yield* written
    const lines = yield* act(status, "only", {})
    expect(linesOf(page).toSorted()).toEqual(lines.map(({ about, subject }) => `${about} ${subject}`).toSorted())
    return {
      page,
      request: rowOf(page, `request ${cenas}`),
      sheet: rowOf(page, `sheet ${cenas}`),
      item: rowOf(page, "item WEB-2"),
      waits: sectionOf(page, "waits")
    }
  })

  it.effect("says that the role writes it, for what it is for and for what waits for it", () =>
    Effect.gen(function*() {
      const its = yield* rows
      expect(its).toMatchObject({
        request: "|Armar las cenas||Pasa primero por el PM, el PM está escribiendo la ficha del producto, desde las 09:00.|",
        sheet: "|La ficha del producto||El PM la está escribiendo, desde las 09:00.|",
        item: "|La lista de compras||El PM está escribiendo la ficha del producto.|"
      })
      expect(its.waits).not.toContain("La ficha del producto")
    }).pipe(Effect.provide(office(with_(askFile(cenas, "La ficha", { for: "sheet", requests: [cenas, alergias] }))))))

  it.effect("says that it waits for the owner, and with what", () =>
    Effect.gen(function*() {
      const its = yield* rows
      expect(its.sheet).toBe("|La ficha del producto||Lista para que la cierres o digas qué le falta, desde las 09:00.||Lo que depende de ella no empieza hasta que la cierres.|")
      expect(its.item).toBe("|La lista de compras||Espera que cierres la ficha del producto.|")
      expect(its.waits).toContain("La ficha del producto")
    }).pipe(Effect.provide(office(with_({
      ...askFile(cenas, "La ficha", { for: "sheet", state: "answered", requests: [cenas] }),
      ...sheetFile({ state: "draft", closed: null, ask: cenas })
    })))))
})
