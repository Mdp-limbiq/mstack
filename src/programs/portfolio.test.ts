import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { setClock } from "../../test/support/clock.ts"
import { ProjectName, Time } from "../core/schema/ids.ts"
import { Misused, Refused } from "../core/schema/errors.ts"
import { MachineStore, Store } from "../core/services/store.ts"
import { Place } from "../core/program/place.ts"
import { chatFiles } from "../notifier/layers.ts"
import { refusedFolder, writeRefused } from "../notifier/refused.ts"
import { addWake, notTaken } from "../notifier/wakes.ts"
import answer from "./answer.ts"
import inbox from "./inbox.ts"
import { chat, decisionFile, noticeFile, requestFile, teamIsThere } from "./owner-side/fixtures/desk.ts"
import { several } from "./owner-side/fixtures/several.ts"
import { says } from "./owner-side/fixtures/team.ts"
import progress from "./progress.ts"
import request from "./request.ts"

const id = "2026-12-20-precio"
/** The same decision in the two: the same id, the same words and so the same mark. */
const both = { "decisions/2026-12-20-precio.md": decisionFile() }
const answersIn = Effect.flatMap(Store, (store) => store.rows("outbox", { kind: "decision.answered" }))
const all = { all: true }

describe("a chat with several projects", () => {
  it.effect("sees one decision at a time, with the name of its project first, and then the rest of each", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({
        facturas: { files: { ...both, "decisions/2026-12-21-otra.md": decisionFile({}, "¿Otra?"), "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro") } },
        agenda: { files: { "decisions/2026-12-19-color.md": decisionFile({}, "¿Qué color?"), "requests/2026-12-10-fin.md": requestFile({ state: "done", evidence: ["se abrió"] }) } }
      })
      yield* its.in("facturas")(says("reply", "Con la próxima versión."))
      const items = yield* its.run(inbox, "only", all)
      expect(items.map((one) => `${one["project"]} ${one["class"]}`)).toEqual(["agenda decision", "facturas team", "agenda request-done", "facturas notice"])
      expect(items[0]).toMatchObject({ more: 2, next: "mstack answer 2026-12-19-color --option <A|B|other> --project agenda" })
      expect(items[0]!["text"]).toMatch(/^Proyecto: agenda\n\n¿Qué color\?/)

      yield* its.run(inbox, "only", { shown: items[0]!["mark"] }, { project: "agenda" })
      yield* its.run(answer, "only", { decision: "2026-12-19-color", option: "A", words: "Azul" }, { project: "agenda" })
      expect((yield* its.run(inbox, "only", all))[0]).toMatchObject({ project: "facturas", class: "decision", more: 1 })
    }).pipe(Effect.scoped))

  it.effect("puts no answer in the wrong one: without the name it is refused, and what one was shown is not of the other", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({ facturas: { files: both }, agenda: { files: both } })
      const [item] = yield* its.run(inbox, "only", all)
      const given = { decision: id, option: "B", words: "Dale" }
      const fails = (effect: Effect.Effect<unknown, unknown>) => Effect.flip(effect)

      expect(yield* fails(its.run(answer, "only", given).pipe(Effect.provideService(Store, {} as never)))).toBeInstanceOf(Misused)
      expect(yield* fails(its.run(inbox, "only", { shown: item!["mark"] }))).toBeInstanceOf(Misused)
      expect(yield* fails(its.run(inbox, "only", {}))).toBeInstanceOf(Misused)

      yield* its.run(inbox, "only", { shown: item!["mark"] }, { project: "facturas" })
      expect(yield* fails(its.run(answer, "only", given, { project: "agenda" }))).toMatchObject({ rule: "never-shown" })
      expect(yield* its.run(answer, "only", given, { project: "facturas" })).toMatchObject([{ state: "answered" }])
      expect(yield* its.in("facturas")(answersIn)).toHaveLength(1)
      expect(yield* its.in("agenda")(answersIn)).toEqual([])
      expect(yield* its.run(inbox, "only", all)).toMatchObject([{ project: "agenda", class: "decision" }])
    }).pipe(Effect.scoped))

  it.effect("not-yours: it only reads a project that has a controller of its own, and so does the chat of one project", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({ facturas: { files: both }, agenda: { files: both, controller: "/otro chat" } })
      const items = yield* its.run(inbox, "only", all)
      expect(items).toMatchObject([{ more: 1 }])
      const mark = items[0]!["mark"] as string
      const agenda = { project: "agenda" }
      for (const no of [
        its.run(inbox, "only", { shown: mark }, agenda),
        its.run(answer, "only", { decision: id, option: "A", words: "A" }, agenda),
        its.run(request, "draft", { text: "Facturas" }, agenda),
        its.run(request, "confirm", { id, text: "x" }, agenda),
        its.run(request, "withdraw", { id }, agenda),
        its.run(request, "accept", { id, tried: "se abrió" }, agenda)
      ]) expect((yield* Effect.flip(no)) as Refused).toMatchObject({ _tag: "Refused", rule: "not-yours" })
      expect(yield* its.in("agenda")(Effect.flatMap(Store, (store) => store.rows("shown")))).toEqual([])
      yield* its.run(inbox, "only", { shown: mark }, { project: "facturas" })
    }).pipe(Effect.scoped))

  it.effect("one that it only reads takes the place of no decision that this chat can close, and offers nothing that is refused", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({
        mia: { files: { "decisions/2026-12-21-mia.md": decisionFile({}, "¿Mía?") } },
        ajena: { files: { "decisions/2026-12-19-ajena.md": decisionFile({}, "¿Ajena?"), "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo") }, controller: "/otro chat" }
      })
      const next = "only the chat that is registered in /otro chat closes it"
      const [first, notice] = yield* its.run(inbox, "only", all)
      expect(first).toMatchObject({ project: "mia", more: 1, next: "mstack answer 2026-12-21-mia --option <A|B|other> --project mia" })
      expect(notice).toMatchObject({ project: "ajena", class: "notice", next })
      expect(yield* its.run(inbox, "only", {}, { project: "ajena" })).toMatchObject([{ class: "decision", next }, { class: "notice", next }])

      yield* its.run(inbox, "only", { shown: first!["mark"] }, { project: "mia" })
      yield* its.run(answer, "only", { decision: "2026-12-21-mia", option: "A", words: "A" }, { project: "mia" })
      expect(yield* its.run(inbox, "only", all)).toMatchObject([{ project: "ajena", class: "decision", more: 0, next }, { class: "notice" }])
      // The owner at a terminal can answer in any of them
      expect((yield* its.run(inbox, "only", all, { caller: { _tag: "Owner", inputIsTerminal: true } }))[0]!["next"]).toMatch(/^mstack answer 2026-12-19-ajena .* --project ajena$/)
      expect((yield* its.run(inbox, "only", {}, { project: "mia", caller: chat })).length).toBe(0)
      expect((yield* its.run(inbox, "only", {}, { project: "ajena", caller: chat }))[0]).toMatchObject({ next })
    }).pipe(Effect.scoped))

  it.effect("gives one line of progress for each project", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({ facturas: { files: both }, agenda: {} })
      for (const name of ["facturas", "agenda"]) yield* its.in(name)(teamIsThere())
      expect(yield* its.run(progress, "only", all)).toEqual([
        { project: "facturas", line: "facturas: En marcha: 0 · Terminado hoy: 0 · Espera por ti: 1 (Qué precio tiene el plan)" },
        { project: "agenda", line: "agenda: En marcha: 0 · Terminado hoy: 0 · Espera por ti: 0" }
      ])
      // A program of one of them says of which one it is
      const [one] = yield* its.run(progress, "only", {}, { project: "agenda" })
      expect(one!["line"]).toMatch(/^agenda: En marcha/)
    }).pipe(Effect.scoped))

  it.effect("takes the wakes of what it read, and a project that does not answer hides no other one", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({ facturas: { files: both }, agenda: { files: both, host: "casa" } })
      const waits = notTaken("chat-1", ["facturas", "agenda"]).pipe(Effect.provideService(MachineStore, its.machine))
      const wake = (name: string) => addWake(ProjectName.make(name), "chat-1", 5).pipe(Effect.provideService(MachineStore, its.machine))
      yield* wake("facturas")
      yield* wake("agenda")
      expect(yield* its.run(inbox, "only", all)).toMatchObject([{ more: 1 }])
      expect(yield* waits).toEqual([])

      its.turnOff("agenda")
      yield* addWake(ProjectName.make("facturas"), "chat-1", 6).pipe(Effect.provideService(MachineStore, its.machine))
      yield* addWake(ProjectName.make("agenda"), "chat-1", 6).pipe(Effect.provideService(MachineStore, its.machine))
      expect(yield* its.run(inbox, "only", all)).toMatchObject([{ project: "facturas", more: 0 }])
      expect(yield* waits).toMatchObject([{ project: "agenda" }])
      // Another chat reads and takes nothing
      yield* its.run(inbox, "only", all, { caller: chat })
      expect(yield* waits).toHaveLength(1)
    }).pipe(Effect.scoped))
})

describe("a project of a server", () => {
  const refused = { request_id: "r-1", program: "answer", arguments: [id, "--option", "B"], input: "Dale, $1500\n", says: "refused: already-answered\nIt was answered with A", at: Time.make("2026-12-23T11:00:00.000Z") }

  it.effect("has in its inbox what the server refused of what was kept, with the owner's words, until it is closed", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({ facturas: { files: { ...both, "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro") }, host: "casa" } }, { isPortfolio: false })
      yield* writeRefused("facturas", refused).pipe(Effect.provideService(Place, its.place("facturas")), Effect.provide(chatFiles))
      yield* addWake(ProjectName.make("facturas"), "chat-1", 5).pipe(Effect.provideService(MachineStore, its.machine))

      const items = yield* its.run(inbox, "only", {})
      expect(items.map((one) => `${one["project"]} ${one["class"]}`)).toEqual(["facturas decision", "facturas team", "facturas notice"])
      const { mark, next, text } = items[1]!
      expect(text).toBe(
        "El servidor casa no aceptó una respuesta tuya, que se había guardado mientras no había conexión. No quedó registrado.\n\n" +
          "Era sobre «precio» (2026-12-20-precio), con la opción B.\n\n" +
          "Decía:\n\nDale, $1500\n\nPor qué: esa pregunta ya tenía respuesta."
      )
      expect(next).toBe(`mstack inbox --shown ${mark}`)
      expect(yield* notTaken("chat-1", ["facturas"]).pipe(Effect.provideService(MachineStore, its.machine))).toEqual([])

      const close = (shown: string, as: object = {}) => its.run(inbox, "only", { shown }, as)
      expect(yield* Effect.flip(close(mark, { caller: chat }))).toMatchObject({ rule: "not-registered" })
      expect(yield* Effect.flip(close(mark.replace(/@.*/, `@${"0".repeat(16)}`)))).toMatchObject({ rule: "text-changed" })
      const [said] = yield* close(mark)
      expect(said!["progress"]).toMatch(/^En marcha: 0/)
      expect(existsSync(join(refusedFolder(its.place("facturas").mstackHome, "facturas"), "r-1.json"))).toBe(false)
      expect((yield* its.run(inbox, "only", {})).map((one) => one["class"])).toEqual(["decision", "notice"])
      expect(yield* Effect.flip(close(mark))).toMatchObject({ rule: "text-changed" })
    }).pipe(Effect.scoped))

  it.effect("says why when the server does not answer, and what is here is printed and closed all the same", () =>
    Effect.gen(function*() {
      yield* setClock()
      const its = yield* several({ facturas: { host: "casa" } }, { isPortfolio: false })
      its.turnOff("facturas")
      const error = yield* Effect.flip(its.run(inbox, "only", {}))
      expect(error).toMatchObject({ _tag: "Unavailable" })
      expect(String(error)).toContain("no route to host")

      yield* writeRefused("facturas", { ...refused, program: "limits", arguments: [], input: null, says: "it has no goal" }).pipe(Effect.provideService(Place, its.place("facturas")), Effect.provide(chatFiles))
      const [item] = yield* its.run(inbox, "only", {})
      expect(item!["text"]).toContain("no aceptó el comando `limits`")
      expect(item!["text"]).not.toMatch(/Decía|Era sobre/)
      // The only thing that is not in the owner's language says so
      expect(item!["text"]).toMatch(/Lo que dijo el servidor, en inglés:\n\nit has no goal$/)
      const [said] = yield* its.run(inbox, "only", { shown: item!["mark"] })
      expect(said!["progress"]).toBe("Ahora no se puede leer qué espera por ti ni cómo va el trabajo en facturas.")
    }).pipe(Effect.scoped))
})
