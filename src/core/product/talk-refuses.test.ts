import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { RecordFiles } from "../../../test/support/records.ts"
import { startingRecords } from "../../../test/support/world.ts"
import inbox from "../../programs/inbox.ts"
import product from "../../programs/product.ts"
import type { Caller } from "../program/caller.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { refusal } from "../stages/fixtures/team.ts"
import { enterBeforeWrite, openIntents } from "./fixtures/died.ts"
import { askFile, roundFile, sheetFile } from "./fixtures/files.ts"
import { answers, chat, closes, headerOf, isShown, layerTalk, replies, sheetIn } from "./fixtures/talk.ts"

// Each refusal of `product reply` and `product close`, in the order of their table, and that nothing is written.

const id = "2026-12-23-cenas"
const ask = (state: string, more: object = {}) => askFile(id, "La ficha", { for: "sheet", state, requests: [id], ...more })
/** The role answered, and the owner has the turn. */
const ready = (header: object = {}) => ({
  ...ask("answered"),
  ...roundFile(1, "Quiero armar cenas.", { by: "request", request: id, state: "answered" }, "El primero"),
  ...sheetFile({ state: "draft", ask: id, closed: null, ...header })
})
const question = askFile("2026-12-23-menu", "¿Qué hace Ana?")
const trial = askFile("2026-12-23-prototipo", "La prueba", { for: "trial", milestone: "m1", state: "answered" })
const stranger: Caller = { _tag: "Chat", chats: [{ tool: "claude", id: "chat-2" }] }

const test = (name: string, files: Readonly<Record<string, string>>, body: Effect.Effect<unknown, unknown, any>, base?: Readonly<Record<string, string>>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTalk(files, base) as any)) as Effect.Effect<unknown>, 30_000)
const writesNothing = Effect.gen(function*() {
  expect((yield* RecordFiles).commits).toEqual([])
  expect(yield* (yield* Store).rows("intent")).toEqual([])
  expect(yield* (yield* Store).rows("outbox")).toEqual([])
})
const isRefused = Effect.fnUntraced(function*(form: "reply" | "close", rule: string, run: Effect.Effect<unknown, unknown, any>) {
  expect(product.contract.forms[form].refusals, `${rule} of ${form}`).toContain(rule)
  expect(yield* refusal(run)).toBe(rule)
})

describe("both refuse", () => {
  test("not-for-this-project, before anything else", ready(), Effect.gen(function*() {
    for (const as of [{}, { caller: stranger }]) {
      yield* isRefused("reply", "not-for-this-project", replies("2026-12-23-nada", " ", {}, as))
      yield* isRefused("close", "not-for-this-project", closes("2026-12-23-nada", undefined, " ", {}, as))
    }
    yield* writesNothing
  }), startingRecords({ lines: ["web"] }))

  test("not-registered: another chat", ready(), Effect.gen(function*() {
    yield* isRefused("reply", "not-registered", replies("2026-12-23-nada", "Sí", {}, { caller: stranger }))
    yield* isRefused("close", "not-registered", closes("2026-12-23-nada", undefined, "Sí", {}, { caller: stranger }))
    // The owner with their own hands is nobody else
    expect(yield* replies(id, "Falta algo", {}, { caller: { _tag: "Owner" } as Caller })).toMatchObject({ id })
  }))

  test("no-such-ask: none, or a question, before the words are looked at", { ...ready(), ...question }, Effect.gen(function*() {
    for (const its of ["2026-12-23-nada", "2026-12-23-menu"]) {
      yield* isRefused("reply", "no-such-ask", replies(its, " "))
      yield* isRefused("close", "no-such-ask", closes(its, undefined, " "))
    }
    yield* writesNothing
  }))

  test("empty-words and no-key", ready(), Effect.gen(function*() {
    const key = `Usa ghp_${"a1B2".repeat(9)}`
    yield* isRefused("reply", "empty-words", replies(id, " \n"))
    yield* isRefused("close", "empty-words", closes(id, undefined, " \n"))
    yield* isRefused("reply", "no-key", replies(id, key))
    yield* isRefused("reply", "no-key", replies(id, "Sí", { understood: key }))
    yield* isRefused("close", "no-key", closes(id, undefined, key))
    yield* writesNothing
  }))
})

describe("`product reply` refuses", () => {
  test("no-such-ask: a trial. What is missing there is a request", { ...ready(), ...trial }, Effect.gen(function*() {
    yield* isRefused("reply", "no-such-ask", replies("2026-12-23-prototipo", "Falta la fecha"))
    yield* writesNothing
  }))

  for (const [state, more] of [["closed", { closed: { at: "2026-12-23T10:00:00.000Z", words: "Sí" } }], ["dropped", { requests: [] }]] as const) {
    test(`sheet-closed: it is ${state}`, { ...ready(), ...ask(state, more) }, Effect.gen(function*() {
      yield* isRefused("reply", "sheet-closed", replies(id, "Falta la fecha"))
      yield* writesNothing
    }))
  }
})

describe("`product close` refuses", () => {
  test("sheet-closed: it was dropped", { ...ready(), ...ask("dropped", { requests: [] }) }, Effect.gen(function*() {
    yield* isRefused("close", "sheet-closed", closes(id, undefined))
    yield* writesNothing
  }))

  test("sheet-closed: with other words. With the same ones it says the same", { ...ready(), ...ask("closed", { closed: { at: "2026-12-23T10:00:00.000Z", words: "Sí, así" } }) }, Effect.gen(function*() {
    yield* isRefused("close", "sheet-closed", closes(id, undefined, "Sí, pero falta algo"))
    expect(yield* closes(id, undefined, "Sí, así")).toMatchObject({ id, state: "closed" })
    expect((yield* RecordFiles).commits).toEqual([])
  }))

  test("text-changed: there is no sheet yet", { ...ask("asked"), ...roundFile(1, "Quiero armar cenas.", { by: "request", request: id }) }, Effect.gen(function*() {
    yield* isRefused("close", "text-changed", closes(id, undefined))
    yield* writesNothing
  }))

  test("text-changed: of another text, also when only whitespace changed", ready(), Effect.gen(function*() {
    yield* isRefused("close", "text-changed", closes(id, undefined))
    const text = yield* isShown
    const before = yield* sheetIn
    yield* replies(id, "¿Y los mercados?")
    yield* answers(id, { text: before.text + "\n" })
    expect((yield* sheetIn).text).toBe(before.text + "\n")
    yield* isRefused("close", "text-changed", closes(id, text))
    expect((yield* headerOf("product")).state).toBe("draft")
  }))

  test("the rev check prevents a close from overwriting a change after the hash check", ready(), Effect.gen(function*() {
    const text = yield* isShown
    const records = yield* Records
    const { value } = yield* records.get("product")
    const newer = { ...value, before: "Otro borrador.\n" }
    const change = records.write({
      by: `product/${id}`,
      message: "Another draft",
      records: [{ kind: "product", id: "", rev: value.header.rev, value: newer }]
    })
    yield* isRefused("close", "text-changed", enterBeforeWrite(change, closes(id, text)))
    expect((yield* records.get("product")).value.before).toBe(newer.before)
    expect((yield* headerOf("product-ask", id)).closed).toBeNull()
    expect(yield* openIntents).toEqual([])
    expect(yield* (yield* Store).rows("outbox", { kind: "product.closed" })).toEqual([])
  }))

  test("never-shown: nobody marked that text", ready(), Effect.gen(function*() {
    const [one] = (yield* Effect.map(chat(inbox, "only"), (its) => [its])) as [{ next: string }]
    const text = / --text (\w+)$/.exec(one.next)![1]!
    yield* isRefused("close", "never-shown", closes(id, text))
    yield* writesNothing
  }))
})

test("a 2.0.3 draft shows its old header content as text and keeps what was shown", ready(), Effect.gen(function*() {
  const { text } = yield* sheetIn
  expect(text).toContain("Ana")
  expect(text).toContain("El menú lleva a la lista de compras.")
  yield* closes(id, yield* isShown)
  expect((yield* headerOf("product-ask", id)).closed.text).toBe(text)
}))

test("only the owner or the registered controller can close even a shown sheet", ready(), Effect.gen(function*() {
  const text = yield* isShown
  expect(product.contract.forms.close.who).toEqual(["owner", "controller", "chat"])
  const callers: Caller[] = [
    { _tag: "Role", role: "product", address: `product/${id}`, session: "its own" },
    { _tag: "Role", role: "general-cto", address: "general-cto", session: "its own" },
    { _tag: "Supervisor" }, { _tag: "Service" }, stranger
  ]
  for (const caller of callers) {
    expect(yield* refusal(closes(id, text, "Sí", {}, { caller }))).toBe(caller === stranger ? "not-registered" : "not-yours")
  }
  expect((yield* headerOf("product")).state).toBe("draft")
  expect((yield* RecordFiles).commits).toEqual([])
  yield* closes(id, text, "Sí", {}, { caller: { _tag: "Owner", inputIsTerminal: true } })
  expect(yield* headerOf("product")).toMatchObject({ state: "closed", closed: { by: "owner", words: "Sí" } })
}))

test("the owner can still close the shown draft while Product has the reply", ready(), Effect.gen(function*() {
  const text = yield* isShown
  const words = "Desayunos, por los datos"
  yield* replies(id, words)
  yield* closes(id, text, "Mejor así como estaba")
  expect(yield* headerOf("product")).toMatchObject({ state: "closed", closed: { by: "controller", words: "Mejor así como estaba" } })
  expect(yield* headerOf("product-ask", id)).toMatchObject({ replies: [{ words }] })
}))

test("an unfinished block of code stays exactly as written, once", ready(), Effect.gen(function*() {
  const words = "Mira:\n```\nconst a = $80"
  yield* replies(id, words)
  expect(yield* replies(id, words)).toMatchObject({ id })
  yield* answers(id)
  expect(yield* headerOf("product-ask", id)).toMatchObject({ replies: [{ words }] })
}))
