import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { layerPlatform } from "../../test/support/platform.ts"
import { setClock, someDay } from "../../test/support/clock.ts"
import { byHours, byShare, change, layerTeam, limited, opens, teamFiles, week } from "../core/accounts/fixtures/team.ts"
import type { Machine } from "../core/accounts/fixtures/computer.ts"
import { providers as someProviders } from "../core/records/fixtures/machine.ts"
import { identityOf } from "../core/accounts/index.ts"
import { Address } from "../core/schema/address.ts"
import { printYaml } from "../core/schema/codec.ts"
import { DatedId, Time } from "../core/schema/ids.ts"
import { makeCodex, signedInAs } from "../dsh/accounts/fixtures/codex.ts"
import { chatFiles } from "../notifier/layers.ts"
import { Ask } from "../notifier/ask.ts"
import { ownerText } from "../owner-text/index.ts"
import { Stages } from "../core/services/stages.ts"
import { act, actOnce, chat, controller, fileOf, read, refusal, requestFile, teamIsThere } from "./owner-side/fixtures/desk.ts"
import { duty, spent } from "./owner-side/fixtures/waits.ts"
import progress from "./progress.ts"
import request from "./request.ts"
import status from "./status.ts"

// The limit of a request, from what the owner says until what they read of it.

const layerOwner = (files: Readonly<Record<string, string>>, machine: Machine = {}) =>
  Layer.mergeAll(
    layerPlatform({ home: "/home" }),
    ownerText("es"),
    chatFiles,
    Layer.mock(Ask)({}),
    Layer.mock(Stages)({ open: Effect.succeed([]) })
  ).pipe(Layer.provideMerge(layerTeam(files, machine)))

const at = (time: string) => Time.make(time)
const line = Effect.map(actOnce(progress, "only", {}, { caller: chat }), (one) => one["line"] as string)
const waiting = (rows: ReadonlyArray<Record<string, unknown>>) => rows.filter(({ about }) => about === "duty" || about === "account")
const statusNow = Effect.map(act(status, "only", {}, { caller: chat }), waiting)

describe("request draft, with a share of the plan", () => {
  const draft = { text: "Quiero facturas con fecha.", limit: { words: "hasta la mitad del plan", until_used_percent: 50 } }
  const mail = "bruno@example.com"
  const plan = { ...someProviders.providers[0]!, left: { source: "codex-app-server", gives: ["percent"] as const, needs: "Codex signed in", version: "1" } }
  const others = someProviders.providers.slice(1)
  const signedIn = (quota_from?: string): Machine => ({
    providers: [plan, ...others],
    accounts: { accounts: [{ id: "plan-1", provider: "plan", ...identityOf(mail), ...(quota_from === undefined ? {} : { quota_from }) }, { id: "key-1", provider: "keys", key: "file:key-1", monthly_usd: 5 }], pools: { main: { account: "plan-1", projects: "all" }, spare: { account: "key-1", projects: "all" } } }
  })
  const files = teamFiles(null)

  it.live("is kept when its use can be read here, and it is read then", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs(mail, { secondary: { used: 12, resets: "2099-12-27T10:00:00.000Z" } }))
      yield* Effect.gen(function*() {
        const kept = yield* actOnce(request, "draft", draft, { caller: controller })
        expect(kept["limit"]).toContain("50")
        expect(yield* fileOf(`requests/${kept["id"]}.md`)).toContain("until_used_percent: 50")
        const asked = (yield* codex.asked).length
        // It was read a moment ago, so nobody reads it again
        yield* actOnce(request, "draft", { ...draft, id: kept["id"], text: "Quiero facturas con hora." }, { caller: controller })
        expect(yield* codex.asked).toHaveLength(asked)
      }).pipe(Effect.provide(layerOwner(files, signedIn(codex.folder))))
    }).pipe(Effect.scoped, Effect.provide(layerTeam({}))), 30_000)

  const refused = (why: string, machine: Machine, its = files) =>
    Effect.gen(function*() {
      const error = yield* Effect.flip(actOnce(request, "draft", draft, { caller: controller }))
      expect(error).toMatchObject({ rule: "request-limit" })
      expect(error.message).toContain(why)
      expect(error.message).toContain("Hours can be held")
      expect(error.message).not.toMatch(/@/)
    }).pipe(Effect.provide(layerOwner(its, machine)))

  it.live("is refused when its use cannot be read, and says which limit can be held", () =>
    Effect.gen(function*() {
      yield* refused("mstack account sign-in plan plan-1", signedIn())
      const codex = yield* makeCodex(signedInAs("berta@example.com", { secondary: { used: 12, resets: "2099-12-27T10:00:00.000Z" } }))
      yield* refused("signed in to an account that is not plan-1", signedIn(codex.folder))
      yield* codex.says(signedInAs(mail, { primary: { used: 12, resets: "2099-12-27T10:00:00.000Z" } }))
      yield* refused("it gives no week", signedIn(codex.folder))
      yield* refused("Nothing can be read", { ...signedIn(), providers: [someProviders.providers[0]!, ...others] })
      const keys = { ...signedIn().accounts, pools: { main: { account: "key-1", projects: "all" as const }, spare: { account: "key-1", projects: "all" as const } } }
      yield* refused("no role of this project works with a plan", { ...signedIn(), accounts: keys })
    }).pipe(Effect.scoped, Effect.provide(layerTeam({}))), 30_000)

  it.effect("hours need nobody that reads, and words that hold nothing are refused", () =>
    Effect.gen(function*() {
      yield* setClock()
      const hours = { ...draft, limit: { words: "de noche no", not_between: ["22:00", "08:00"] } }
      expect((yield* actOnce(request, "draft", hours, { caller: controller }))["limit"]).toContain("22:00")
      expect(yield* refusal(request, "draft", { ...draft, limit: { words: "sin gastar mucho" } }, { caller: controller })).toBe("request-limit")
    }).pipe(Effect.provide(layerOwner(files, signedIn()))))
})

describe("what waits for its own limit", () => {
  const files = (limit: object) => teamFiles(limit, {
    [`requests/${limited}.md`]: requestFile({ state: "taken", items: ["WEB-001"], limit }, "x", "Fechas")
  })
  const stopped = Effect.gen(function*() {
    yield* teamIsThere(someDay)
    yield* opens(change("dates", "WEB-001"))
    yield* duty("write", "dates", "writer/dates", { waits_for: "limit" })
  })

  it.effect("by hours: which request and until when, in status and in the line of progress", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T23:00:00.000Z")
      yield* stopped
      yield* teamIsThere("2026-12-23T23:00:00.000Z")
      expect(yield* statusNow).toMatchObject([{ waits: "limit", until: "2026-12-24T08:00:00.000Z", waits_for: `the limit of its request ${limited}` }])
      expect(yield* line).toContain(" · Esperan por el límite que pusiste: «Fechas», hasta el 24 de diciembre a las 05:00")
      expect(yield* line).not.toContain("cupo")
      // Whoever asks for the request finds what of it waits
      expect((yield* read(status, "only", { name: limited }, { caller: chat }))).toContain("duty write dates: waiting")
    }).pipe(Effect.provide(layerOwner(files(byHours)))))

  it.effect("with only an item that nobody may open yet, that no duty says: it does not move, and it is not ready", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T23:00:00.000Z")
      yield* teamIsThere("2026-12-23T23:00:00.000Z")
      expect(yield* line).toContain(" · Esperan por el límite que pusiste: «Fechas», hasta el 24 de diciembre a las 05:00")
      expect(yield* line).toContain("En marcha: 1 (Totales)")
      const items = (yield* act(status, "only", {}, { caller: chat })).filter(({ subject }) => /^WEB/.test(subject))
      expect(items).toMatchObject([
        { about: "item", subject: "WEB-001", waits: "limit", until: "2026-12-24T08:00:00.000Z", waits_for: `the limit of its request ${limited}` },
        { about: "next", subject: "WEB-002", state: "ready to open" },
        { about: "next", subject: "WEB-003", state: "ready to open" }
      ])
    }).pipe(Effect.provide(layerOwner({
      ...files(byHours),
      "milestones.yaml": printYaml({ format: "2.0", rev: 1, milestones: [{ id: "m1", title: "Se factura", state: "open", done_when: ["Sale una"], evidence: null, lesson: null }] })
    }))))

  it.effect("one that passed up to its CTO waits for it too", () =>
    Effect.gen(function*() {
      yield* setClock("2026-12-23T23:00:00.000Z")
      yield* teamIsThere("2026-12-23T23:00:00.000Z")
      yield* opens(change("dates", "WEB-001"))
      yield* duty("write", "dates", "writer/dates", { passed_to: Address.make("general-cto") })
      expect(yield* statusNow).toMatchObject([{ waits: "limit", state: "left undone", until: "2026-12-24T08:00:00.000Z" }])
      expect(yield* line).toContain("Esperan por el límite que pusiste: «Fechas»")
    }).pipe(Effect.provide(layerOwner(files(byHours)))))

  it.effect("by the week of the plan, and when nobody can read it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* stopped
      yield* week(60)
      expect(yield* statusNow).toMatchObject([{ account: "plan-1", until: "2026-12-27T10:00:00.000Z", waits_for: `the limit of its request ${limited} by the week of plan-1` }])
      expect(yield* line).toContain("«Fechas», hasta el 27 de diciembre a las 07:00")
      yield* week(60, { resets_at: null })
      expect(yield* line).toContain("«Fechas», hasta que empiece otra vez la semana del plan")
      yield* week(1, { read_at: at("2026-12-23T10:00:00.000Z"), error: "it did not answer" })
      expect((yield* statusNow)[0]!["text"]).toContain("nobody could read the week of plan-1 in the last hour (it did not answer)")
      expect(yield* line).toContain("«Fechas», hasta que se pueda leer cuánto se usó del plan")
    }).pipe(Effect.provide(layerOwner(files(byShare)))))
})

it.effect("a role that never started waits for the account of its row, with the hour of the plan when the refusal had none", () =>
  Effect.gen(function*() {
    yield* setClock()
    yield* teamIsThere()
    yield* duty("take-request", DatedId.make("2026-12-22-nuevo"), "general-cto", { waits_for: "account" })
    yield* spent("plan-1", { next_try_at: at("2026-12-23T12:30:00.000Z") })
    expect(yield* line).toContain("Esperan cupo: director técnico, sin hora conocida, se vuelve a probar a las 09:30")
    yield* week(100)
    expect(yield* line).toContain("Esperan cupo: director técnico, hasta el 27 de diciembre a las 07:00 según el plan")
    const rows = yield* statusNow
    expect(rows).toMatchObject([
      { about: "duty", account: "plan-1", waits: "account", until: "2026-12-27T10:00:00.000Z" },
      { about: "account", subject: "plan-1", state: "spent", until: "2026-12-27T10:00:00.000Z" }
    ])
    expect(rows[1]!["text"]).toContain("with the hour of its plan, tried again at 2026-12-23 09:30")
    yield* spent("plan-1", { resets_at: at("2026-12-23T17:00:00.000Z") })
    expect(yield* line).toContain("director técnico, hasta las 14:00")
    // The other account of the same plan is saved, and nobody speaks of it
    expect(JSON.stringify([yield* line, yield* act(status, "only", {}, { caller: chat })])).not.toContain("plan-2")
  }).pipe(Effect.provide(layerOwner(teamFiles(null, { "requests/2026-12-22-nuevo.md": requestFile({ state: "confirmed" }) })))))
