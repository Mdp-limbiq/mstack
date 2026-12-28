import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { setClock } from "../../../test/support/clock.ts"
import type { AnyProgram } from "../../core/program/contract.ts"
import { Address } from "../../core/schema/address.ts"
import { Uuid } from "../../core/schema/ids.ts"
import { Store } from "../../core/services/store.ts"
import answer from "../answer.ts"
import askOwner from "../ask-owner.ts"
import inbox from "../inbox.ts"
import notifyOwner from "../notify-owner.ts"
import request from "../request.ts"
import send from "../send.ts"
import { act, decisionFile, desk, generalCto, itemFile, noticeFile, requestFile } from "./fixtures/desk.ts"
import type { As } from "./fixtures/desk.ts"
import { asks, layerTeamDuties, says } from "./fixtures/team.ts"

// A project on a server gives each call an id, and a call whose answer was lost comes again with the same one. What is
// kept in the transaction of the change is what is printed, so the second call says the same and does nothing.

/** What a call of the owner's side changes in the store. Rows come in any order. */
const written = Effect.flatMap(Store, (store) =>
  Effect.map(
    Effect.all([store.rows("shown"), store.rows("intent"), store.rows("event"), store.rows("outbox"), store.rows("inbox")]),
    (tables) => tables.map((rows) => rows.map((row) => JSON.stringify(row)).sort())
  ))

const twice = Effect.fnUntraced(function*(program: AnyProgram, word: string, given: object, as: As = {}) {
  const id = Uuid.make(randomUUID())
  const first = yield* act(program, word, given, { ...as, id })
  const after = yield* written
  expect(first).toHaveLength(1)
  expect(yield* act(program, word, given, { ...as, id })).toEqual(first)
  expect(yield* written).toEqual(after)
  expect(yield* (yield* Store).rows("call", { request_id: id })).toMatchObject([{ exit_code: 0, output: JSON.stringify(first) }])
  return first[0]!
})

const cto = { caller: generalCto }
const marks = Effect.map(act(inbox, "only", {}), (all) => all.map(({ mark }) => mark as string))
const progress = { progress: expect.any(String) }

describe("a call that is repeated with its id says the same and is done once", () => {
  it.effect("inbox --shown, of a decision, of a request and of a notice", () =>
    Effect.gen(function*() {
      yield* setClock()
      const all = yield* marks
      expect(all.map((mark) => mark.split("/")[0])).toEqual(["decision", "request", "notice", "request"])
      for (const shown of all) expect(yield* twice(inbox, "only", { shown })).toEqual(progress)
      expect(yield* (yield* Store).rows("shown")).toHaveLength(4)
      // It was shown, so its answer holds
      expect(yield* twice(answer, "only", { decision: "2026-12-20-precio", option: "B", words: "Dale" })).toMatchObject({ state: "answered" })
      expect((yield* marks).map((mark) => mark.split("@")[0])).toEqual(["request/2026-12-10-terminado", "request/2026-12-18-borrador"])
    }).pipe(Effect.provide(desk({
      "decisions/2026-12-20-precio.md": decisionFile(),
      "requests/2026-12-10-terminado.md": requestFile({ state: "done", evidence: ["se abrió: tiene fecha"] }),
      "requests/2026-12-18-borrador.md": requestFile(),
      "notices/2026-12-22-parado.md": noticeFile("stopped", "Se detuvo el cobro")
    }))))

  it.effect("inbox --shown and send --reply-to, of what the team answered and asked", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* says("reply", "Con la próxima versión.", yield* asks("¿Cuándo sale el PDF?"))
      const question = yield* says("question", "¿El plan nuevo ya se anunció?")
      for (const shown of yield* marks) expect(yield* twice(inbox, "only", { shown })).toEqual(progress)
      yield* twice(send, "only", { address: Address.make("general-cto"), reply_to: question, text: "Todavía no" })
      expect(yield* marks).toEqual([])
    }).pipe(Effect.provide(Layer.provideMerge(layerTeamDuties, desk()))))

  it.effect("each step of a request, also with a limit", () =>
    Effect.gen(function*() {
      yield* setClock()
      const limit = { words: "de noche no", not_between: ["22:00", "08:00"] }
      const said = "no trabaja entre las 22:00 y las 8:00."
      const draft = yield* twice(request, "draft", { text: "Facturas con fecha", limit })
      expect(draft).toMatchObject({ text: "Facturas con fecha", limit: said })
      const id = draft["id"] as string
      const corrected = yield* twice(request, "draft", { id, text: "Facturas con fecha y hora" })
      expect(corrected).toMatchObject({ id, limit: said })
      yield* twice(request, "confirm", { id, text: corrected["hash"] })
      const half = yield* twice(request, "draft", { id, text: "", limit: { words: "ni de tarde", not_between: ["13:00", "08:00"] } })
      expect(half["limit"]).toContain("13:00")
      yield* twice(request, "confirm", { id, text: half["hash"] })
      yield* twice(request, "take", { id, items: ["WEB-1"] }, cto)
      yield* twice(request, "done", { id, evidence: ["se abrió: tiene fecha"] }, cto)
      yield* twice(request, "return", { id, tried: "Abrí la 2 y no tiene fecha" })
      yield* twice(request, "done", { id, evidence: ["se abrieron las dos"] }, cto)
      expect(yield* twice(request, "accept", { id, tried: "Abrí las dos" })).toMatchObject({ state: "accepted" })
      const other = yield* twice(request, "draft", { text: "Otra cosa" })
      expect(other["limit"]).toBeNull()
      expect(yield* twice(request, "withdraw", { id: other["id"] })).toMatchObject({ state: "withdrawn" })
    }).pipe(Effect.provide(desk({ "backlog/WEB-1.md": itemFile("WEB-1", { state: "done" }) }))))

  it.effect("ask-owner and notify-owner", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* twice(askOwner, "only", {
        kind: "product",
        question: "¿Qué precio tiene el plan?",
        case: "Un estudio con 300 facturas al mes.",
        options: [{ key: "A", text: "Fijo", cost: "nada" }, { key: "B", text: "Por factura", cost: "USD 20 al mes", recommended: true }]
      }, cto)
      yield* twice(notifyOwner, "only", { kind: "stopped", text: "# Se detuvo el cobro\n\nEl banco no responde." }, cto)
      expect(yield* marks).toHaveLength(2)
    }).pipe(Effect.provide(desk())))
})
