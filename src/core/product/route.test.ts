import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { RecordFiles } from "../../../test/support/records.ts"
import { startingRecords } from "../../../test/support/world.ts"
import { requestFile } from "../../programs/owner-side/fixtures/desk.ts"
import request from "../../programs/request.ts"
import { printYaml } from "../schema/codec.ts"
import { itemFile, refusal } from "../stages/fixtures/team.ts"
import { answers, asksFor, asksSheet, chat, chatReads, closes, closesSheet, headerOf, isShown, layerTalk, sends, sentOf, takes } from "./fixtures/talk.ts"

// `request take`, and what the owner asked of the product role.

const items = { ...itemFile(), ...itemFile({ id: "WEB-002", state: "proposed" }) }
const test = (name: string, body: Effect.Effect<unknown, unknown, any>, files: Readonly<Record<string, string>> = {}, base?: Readonly<Record<string, string>>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTalk({ ...items, ...files }, base) as any)) as Effect.Effect<unknown>, 30_000)

const names = { items: ["WEB-001"] }
const asked = asksFor("Quiero sumar los desayunos de la semana.")

describe("`request take`", () => {
  test("ties a confirmed request to its items, and adds others later", Effect.gen(function*() {
    const id = yield* asked
    expect(yield* refusal(takes(id, {}))).toBe("request-items")
    expect(yield* takes(id, names)).toEqual({ id, state: "taken", items: ["WEB-001"] })
    expect(yield* takes(id, { items: ["WEB-002"] })).toMatchObject({ state: "taken", items: ["WEB-001", "WEB-002"] })
    expect((yield* headerOf("backlog", "WEB-002")).state).toBe("open")
    const { commits } = yield* RecordFiles
    const many = commits.length
    yield* takes(id, { items: ["WEB-002"] })
    expect(commits).toHaveLength(many)
  }))

  test("goes on while its sheet is talked over, and one that is taken goes to the role once more", Effect.gen(function*() {
    const id = yield* asked
    const ask = yield* sends(id)
    expect(yield* takes(id, names)).toMatchObject({ state: "taken" })
    yield* answers(ask)
    yield* closes(ask, yield* isShown, "Sí")
    expect((yield* asksSheet(id, "otra")).id).not.toBe(ask)
    expect((yield* headerOf("request", id)).state).toBe("taken")
  }))

  const milestones = {
    "milestones.yaml": printYaml({
      format: "2.0",
      rev: 1,
      milestones: [
        { id: "m1", title: "Primera", state: "open", done_when: ["Se abre el menú"], evidence: null, lesson: null },
        { id: "m2", title: "Segunda", state: "done", done_when: ["Se cocina"], evidence: ["Se cocinó"], lesson: "none" }
      ]
    })
  }
  test("refuses a proposed item of a milestone where nobody works", Effect.gen(function*() {
    const id = yield* asked
    expect(yield* refusal(takes(id, { items: ["WEB-001", "WEB-003"] }))).toBe("milestone-not-open")
    expect((yield* headerOf("backlog", "WEB-003")).state).toBe("proposed")
    expect(yield* takes(id, names)).toMatchObject({ state: "taken" })
  }), { ...milestones, ...itemFile({ id: "WEB-003", state: "proposed", milestone: "m2" }) })

  test("opens again an item that was dropped, so that somebody moves it", Effect.gen(function*() {
    const id = yield* asked
    expect(yield* takes(id, { items: ["WEB-003"] })).toMatchObject({ state: "taken", items: ["WEB-003"] })
    expect((yield* headerOf("backlog", "WEB-003")).state).toBe("open")
  }), itemFile({ id: "WEB-003", state: "dropped" }))

  test("refuses one that is not confirmed, or that is not there", Effect.gen(function*() {
    const { id } = yield* chat(request, "draft", { text: "Quiero marcar alergias." })
    expect(yield* refusal(takes(id, names))).toBe("not-confirmed")
    expect(yield* refusal(takes("2026-12-23-nada", names))).toBe("no-such-request")
  }))

  const old = "2026-12-20-viejo"
  test("one from before, with its route, is read and taken", Effect.gen(function*() {
    expect(yield* takes(old, names)).toMatchObject({ state: "taken" })
    expect((yield* headerOf("request", old)).product).toMatchObject({ way: "update" })
  }), { [`requests/${old}.md`]: requestFile({ state: "confirmed", product: { way: "update", why: "Es nuevo", at: "2026-12-20T16:00:00.000Z" } }) })

  test("the owner's words for the product role are refused in a project that did not start with this mstack", Effect.gen(function*() {
    expect(yield* refusal(chat(request, "draft", { text: "Quiero marcar alergias.", product: "Que pase por el PM" }))).toBe("not-for-this-project")
  }), {}, startingRecords({ lines: ["web"] }))
})

describe("what the owner asked of the product role", () => {
  test("is in the draft that they confirm, and the text that they confirm has it", Effect.gen(function*() {
    const draft = yield* chat(request, "draft", { text: "Quiero cambiar el pie.", product: "Que pase por el PM" })
    expect(draft).toMatchObject({ product: "Que pase por el PM" })
    expect(yield* chatReads(request, "draft", { text: "Quiero cambiar el pie.", product: "Que pase por el PM" })).toContain("Que pase por el PM")
    const without = yield* chat(request, "draft", { id: draft.id, text: "Quiero cambiar el pie.", product: null })
    expect(without.hash).not.toBe(draft.hash)
    expect(yield* refusal(chat(request, "confirm", { id: draft.id, text: draft.hash }))).toBe("text-changed")
    expect((yield* headerOf("request", draft.id)).product_asked).toBeNull()
    // What they said is kept while nobody says something else of it
    yield* chat(request, "draft", { id: draft.id, text: "Quiero cambiar el pie.", product: "Que pase por el PM" })
    const { hash } = yield* chat(request, "draft", { id: draft.id, text: "Quiero cambiar el pie y la cabeza." })
    yield* chat(request, "confirm", { id: draft.id, text: hash })
    expect((yield* headerOf("request", draft.id)).product_asked).toBe("Que pase por el PM")
    expect((yield* sentOf("request.confirmed"))[0]!.text).toContain("Que pase por el PM")
  }))
})
