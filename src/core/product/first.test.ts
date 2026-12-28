import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { startingRecords } from "../../../test/support/world.ts"
import open from "../../programs/open.ts"
import status from "../../programs/status.ts"
import { goesOn } from "../../dsh/supervisor/fibers/awake.ts"
import { readHeld } from "../accounts/held.ts"
import { owed, owedOf } from "../architectures/fixtures/programs.ts"
import { itemsNow } from "../duties/items/ready.ts"
import { anyKind } from "../records/kinds.ts"
import { readRecord } from "../schema/records/index.ts"
import { Admission } from "../services/admission.ts"
import { Records } from "../services/records.ts"
import { as, cto, itemFile, refusal } from "../stages/fixtures/team.ts"
import { answers, asksFor, asksSheet, chats, closes, closesSheet, isShown, layerTalk, replies, sends, takes, withdraws } from "./fixtures/talk.ts"

// The sheet of the product beside the work: what opens, what is owed, what the limit of a request holds and what `mstack status`
// says.

const layerRoom = Layer.mock(Admission)({ roomForChange: Effect.succeed(true) })
const test = (name: string, body: Effect.Effect<unknown, unknown, any>, files: Readonly<Record<string, string>> = {}, base?: Readonly<Record<string, string>>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(Layer.merge(layerTalk(files, base), layerRoom) as any)) as Effect.Effect<unknown>, 30_000)

const item = (id: string, over: object = {}) => itemFile({ id, milestone: "m1", ...over })
const cenas = asksFor("Quiero armar las cenas de la semana.")
const desayunos = asksFor("Quiero sumar los desayunos de la semana.")
/** The one item of a request, as its CTO writes it. */
const writes = Effect.fnUntraced(function*(id: string, its: string) {
  const records = yield* Records
  const value = yield* Effect.fromResult(readRecord(anyKind("backlog"), Object.values(item(id, { request: its }))[0]!))
  yield* records.write({ records: [{ kind: "backlog", id, rev: 0, value: value as never }], message: "Write it", by: "general-cto" })
})
const ready = Effect.map(itemsNow, (now) => now.ready.map((one) => one.item.id as string).toSorted())
const opens = (name: string, its: string | undefined, given: object = {}) =>
  as(cto, open, { name, kind: "fix", ...(its === undefined ? { goal: "Se ve", left_out: "Nada", proof: "Se abre" } : { item: its }), ...given })
const one = (kind: "take-request") => Effect.map(owedOf(kind), (all) => {
  expect(all).toHaveLength(1)
  return all[0]!
})
const textOf = (duty: any) => owed(({ message }) => Effect.map(message(duty), ({ body }) => (body as { readonly text: string }).text))
const inStatus = (subject: string) => Effect.map(chats(status, "only"), (all) => all.find((line) => line.subject === subject))

test("an item is ready and opens whether or not the product has a sheet", Effect.gen(function*() {
  expect(yield* ready).toEqual(["WEB-001"])
  yield* sends(yield* cenas)
  expect(yield* ready).toEqual(["WEB-001"])
  expect(yield* opens("web", "WEB-001")).toMatchObject({ change: "web" })
}), item("WEB-001"))

describe("what is owed", () => {
  test("the request is of the general CTO until somebody asks for its sheet, and again when it is closed", Effect.gen(function*() {
    const its = yield* cenas
    expect(yield* one("take-request")).toMatchObject({ address: cto, subject: its, waits_for: null })
    const marked = yield* one("take-request")
    expect(yield* textOf(marked)).toContain("`product ask`")
    const { id } = yield* asksSheet(its)
    const talked = yield* one("take-request")
    expect(talked).toMatchObject({ waits_for: "reply", revision: marked.revision })
    yield* answers(id)
    expect(yield* one("take-request")).toMatchObject({ waits_for: "owner", revision: marked.revision })
    yield* closes(id, yield* isShown, "Sí, por las fuentes")
    const closed = yield* one("take-request")
    expect(closed).toMatchObject({ waits_for: null })
    expect(closed.revision).not.toBe(marked.revision)
    expect(closed.says).toContain(id)
    expect(yield* owed(({ message }) => message(closed))).toMatchObject({ kind: "product.closed", to: cto, subject: its, body: { outcome: "closed", words: "Sí, por las fuentes" } })
    yield* writes("WEB-010", its)
    yield* takes(its, { items: ["WEB-010"] })
    expect(yield* owedOf("take-request")).toEqual([])
  }))

  const model = { model: "a", effort: "high", pool: "main" }
  const people = startingRecords({
    lines: ["web"], started_on: "2.0",
    roles: Object.fromEntries(["general-cto", "infrastructure-cto", "line-cto", "architect", "writer", "reviewer", "documenter", "operator", "researcher", "product"].map((role) => [role, role === "reviewer" ? { ...model, model: "b" } : model])) as never
  })
  test("with only the owner left to answer, nothing goes on by itself, so the computer may sleep", Effect.gen(function*() {
    const goes = Effect.map(owed(({ now }) => now), (all) => all.filter(goesOn).map(({ kind }) => kind))
    const id = yield* sends(yield* cenas)
    expect(yield* goes).toEqual(["product"])
    yield* answers(id)
    expect(yield* goes).toEqual([])
    yield* isShown
    expect(yield* goes).toEqual([])
    yield* replies(id, "Falta algo")
    expect(yield* goes).toEqual(["product"])
    yield* answers(id)
    yield* closes(id, yield* isShown, "Sí")
    expect(yield* goes).toEqual(["take-request"])
  }), {}, people)
})

describe("the limit of a request", () => {
  test("holds the sheet that is for it, whoever else is in it, and goes with it", Effect.gen(function*() {
    // Whatever the zone of the computer is, it is not half past
    const night = { words: "hoy no", not_between: ["00:35", "00:25"] }
    const [plain, limited] = [yield* cenas, yield* asksFor("Quiero sumar los desayunos de la semana.", { limit: night })]
    yield* sends(plain)
    const heldNow = Effect.gen(function*() {
      const held = yield* readHeld()
      return (yield* owedOf("product")).map(({ address, subject }) => held({ address, subject })?.request)
    })
    yield* setClock("2026-12-23T23:00:00.000Z")
    expect(yield* heldNow).toEqual([undefined])
    yield* asksSheet(limited, "desayunos")
    expect(yield* heldNow).toEqual([limited])
    yield* withdraws(limited)
    expect(yield* heldNow).toEqual([undefined])
  }))
})

describe("`mstack status`", () => {
  test("says of the request, the sheet and each item who they wait for", Effect.gen(function*() {
    const its = yield* cenas
    expect(yield* inStatus(its)).toMatchObject({ about: "request", state: "confirmed", waits_for: "general-cto to take it" })
    expect(yield* inStatus("WEB-001")).toMatchObject({ about: "next" })
    const { id } = yield* asksSheet(its)
    expect(yield* inStatus(its)).toMatchObject({ sheet: "role", waits: "reply" })
    // The request has the name of its ask, or not
    const sheetLine = Effect.map(chats(status, "only"), (all) => all.find((line) => line.about === "sheet"))
    expect(yield* sheetLine).toMatchObject({ subject: id, state: "asked", waits: "reply" })
    yield* answers(id)
    expect(yield* sheetLine).toMatchObject({ subject: id, state: "answered", waits: "owner", waits_for: "the owner to close it, or to say what is missing" })
    expect(yield* inStatus(its)).toMatchObject({ sheet: "owner", waits: "owner" })
    yield* closes(id, yield* isShown, "Sí")
    expect(yield* sheetLine).toBeUndefined()
    expect((yield* inStatus(its)).sheet).toBeUndefined()
  }), item("WEB-001"))
})
