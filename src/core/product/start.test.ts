import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { defaultProject, startingRecords } from "../../../test/support/world.ts"
import askOwner from "../../programs/ask-owner.ts"
import answer from "../../programs/answer.ts"
import architecture from "../../programs/architecture.ts"
import inbox from "../../programs/inbox.ts"
import product from "../../programs/product.ts"
import progress from "../../programs/progress.ts"
import recordProgram from "../../programs/record.ts"
import requestProgram from "../../programs/request.ts"
import send from "../../programs/send.ts"
import { pointText, puts as putPoint } from "../architectures/fixtures/method.ts"
import { one, owed, owedOf, submits } from "../architectures/fixtures/programs.ts"
import { architectOf } from "../architectures/messages.ts"
import { itemsOf, milestonesOf, shapeOf, StartWay } from "../guidance/fixtures/start-shapes.ts"
import { itemsNow, preparedOf } from "../duties/items/ready.ts"
import { architecture as architectureContract } from "../program/contracts/architecture.ts"
import { InboxItem } from "../program/contracts/inbox.ts"
import { Sent } from "../program/contracts/shared.ts"
import { Address } from "../schema/address.ts"
import { DatedId, MilestoneId, Slug } from "../schema/ids.ts"
import { Admission } from "../services/admission.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { cto, itemFile, openChange, refusal } from "../stages/fixtures/team.ts"
import { productOf } from "./now.ts"
import { answers, asksFor, chat, chats, closes, isShown, layerTalk, sends, sentOf, signals, takes } from "./fixtures/talk.ts"

// The first milestones of each way to start, as the guide `start-a-project` gives them, in the hands of the programs: what
// opens by itself, and what somebody is woken for.

const puts = Effect.fnUntraced(function*(kind: "milestones" | "backlog", id: string | undefined, record: string) {
  const rev = (yield* (yield* Records).find(kind, id))?.value.header.rev ?? 0
  return yield* one(cto, recordProgram, "put", { kind, ...(id === undefined ? {} : { id }), rev, record })
})
const opensAlone = Effect.map(itemsNow, (now) => preparedOf(now).map(({ id }) => id as string))
/** All that a CTO owes, of whatever kind. */
const owedNow = Effect.map(owed(({ now }) => now), (all) =>
  all.filter(({ address }) => /^(general|line)-cto/.test(address))
    .map(({ address, kind, subject, says, waits_for }) => `${address}: ${kind} ${kind === "pending" ? says : subject}${waits_for === null ? "" : `, waits for ${waits_for}`}`))
/** The two answers of the owner to a trial. */
const verdicts = ["La abrí y me sirve.", "Con que lo haya probado el PM ya alcanza."]
const row = { model: "model-a", effort: "high", pool: "main" } as const
const roles = { ...defaultProject.roles, architect: row, product: row }
type Lines = readonly [string, ...ReadonlyArray<string>]
const each: ReadonlyArray<Lines> = [["web"], ["web", "api"]]
const layerRoom = (lines: Lines) =>
  Layer.merge(layerTalk({}, startingRecords({ lines, roles, started_on: "2.0" })), Layer.mock(Admission)({ roomForChange: Effect.succeed(true) }))
const web = (request: string) => ({ line: "web", request })
const closeM1 = expect.stringMatching(/^general-cto: pending .*end of the milestone m1/)
const closeM2 = expect.stringMatching(/^general-cto: pending .*end of the milestone m2/)

const classify = Effect.fnUntraced(function*(request: DatedId, line: string) {
  const records = yield* Records
  const store = yield* Store
  yield* one(cto, recordProgram, "log", { subject: request, decision: line, why: "Es un uso completo.", evidence: `requests/${request}.md` })
  const handoff = `${request}\n${line}`
  const sent = Schema.decodeUnknownSync(Sent)(yield* one(cto, send, "only", { address: Address.make("controller"), text: handoff }))
  const entries = Schema.decodeUnknownSync(Schema.Array(InboxItem))(yield* chats(inbox, "only"))
  const shown = entries.find(({ text }) => text.endsWith(handoff))
  expect(shown?.text).toBe(`El equipo pregunta:\n\n${handoff}`)
  if (shown === undefined) throw new Error("The Controller did not receive the classification")
  yield* chats(inbox, "only", { shown: shown.mark })
  const reply = Schema.decodeUnknownSync(Sent)(yield* chat(send, "only", { address: cto, reply_to: sent.id, text: "Mostrado sin cambios." }))
  expect(yield* store.row("outbox", { message: reply.id })).toMatchObject({ address: cto, reply_to: sent.id, kind: "reply" })
  expect((yield* records.decisionLog).find(({ subject }) => subject === request)).toMatchObject({ decision: line })
})

const highCases = [{
  goal: "Cobrar una factura sin duplicados",
  uncertainty: "probar el reintento tras un corte",
  sign: "Cortar después del cobro y antes de registrar la respuesta; al reintentar quedan un solo cobro y un pago registrado.",
  probe: "Ensayo simulado: se pierde la primera respuesta y el reintento deja un cobro y un pago registrado.",
  failure: "Una segunda solicitud podría volver a cobrar la factura.",
  decision: "Usar la misma referencia de factura en cada intento y recuperar el pago antes de responder.",
  irreversible: true
}, {
  goal: "Reservar el saldo de una factura sin transferirlo",
  uncertainty: "probar el reintento, la cancelación y el vencimiento",
  sign: "Un reintento deja una sola reserva; cancelarla o dejarla vencer devuelve el saldo completo sin transferir fondos.",
  probe: "Ensayo simulado: un reintento dejó una sola reserva y tanto la cancelación como el vencimiento devolvieron todo el saldo.",
  failure: "Una reserva duplicada inmoviliza el doble del saldo hasta que se cancela o vence.",
  decision: "Reutilizar la reserva temporal que ya ofrece el proveedor y recuperar su estado por referencia de factura.",
  irreversible: false
}] as const

it.effect.each(highCases)("holds the High-risk outcome '$goal' for the owner", ({ goal, uncertainty, sign, probe, failure, decision, irreversible }) =>
  Effect.gen(function*() {
    const leftOut = "Reembolsos y cambios a otros proveedores"
    const request = Schema.decodeUnknownSync(DatedId)(yield* asksFor(`${goal}.`))
    const ask = yield* sends(request, "saldo")
    yield* answers(ask, { text: `Ana: ${goal}. ¿Empezamos con un ensayo sin dinero real?` })
    yield* closes(ask, yield* isShown, "Sí, con el ensayo.")

    const item = "WEB-001"
    const milestone = MilestoneId.make("m1")
    const itemText = (state: "blocked" | "open") => itemFile({
      id: item, milestone, request, state, goal, kind: "feature", serves: goal,
      proof: sign, left_out: leftOut, touches: ["src/balance.ts"],
      blocked_by: state === "blocked" ? "Mostrar la clasificación, registrar la prueba y decidir la arquitectura" : null,
      opens: state === "blocked" ? "cto" : "itself"
    })[`backlog/${item}.md`]!.replace(`# The date of ${item}`, `# ${goal}`)
    yield* puts("milestones", undefined, milestonesOf({ milestones: [{ id: milestone, title: goal, done_when: [sign] }] }, 2))
    yield* puts("backlog", item, itemText("blocked"))
    yield* takes(request, { items: [item] })
    const manual = () => openChange("saldo-factura", { item, kind: "feature" })
    const stillHeld = Effect.gen(function*() {
      expect(yield* opensAlone).toEqual([])
      expect(yield* refusal(manual())).toBe("item-not-ready")
    })
    yield* stillHeld
    yield* classify(request, `Tamaño: 1 (${goal.toLowerCase()}) | Riesgo: alto (dinero) | Incertidumbre: ${uncertainty}`)
    yield* stillHeld

    const records = yield* Records
    yield* one(cto, recordProgram, "log", { subject: item, decision: probe, why: sign, evidence: "Caso sintético: proveedor simulado, sin dinero real" })
    expect((yield* records.decisionLog).find(({ subject }) => subject === item)).toMatchObject({ decision: probe })
    yield* stillHeld

    const asked = yield* one(cto, architecture, "ask", { slug: "saldo", problem: goal, must_hold: [sign], left_out: leftOut, items: [item] })
    const { id } = Schema.decodeUnknownSync(architectureContract.forms.ask.output)(asked)
    const architect = architectOf(id)
    const point = Slug.make("balance-once")
    yield* putPoint(id, point, pointText([{ at: "today", state: "closed" }], { door: false, novel: false, irreversible, rests_on: [`decision-log.tsv: ${item}`] }, decision)
      .replace("A notice is sent twice.", failure)
      .replace("## What has to hold\n", `## What has to hold\n${sign}\n`))
    yield* submits(architect, id, { text: decision, points: [point] })
    expect(yield* refusal(one(cto, architecture, "decide", { slug: id, why: probe }))).toBe("waits-for-owner")
    yield* stillHeld
    const { id: approval } = yield* one(cto, askOwner, "only", { architecture: id })
    const entries = Schema.decodeUnknownSync(Schema.Array(InboxItem))(yield* chats(inbox, "only"))
    const question = entries.find(({ text }) => text.includes(id))
    if (question === undefined) throw new Error("The Controller did not receive the architecture")
    yield* chats(inbox, "only", { shown: question.mark })
    yield* chat(answer, "only", { decision: approval, option: "A", words: "Sí, aprobado." })
    yield* one(cto, architecture, "decide", { slug: id, decision: approval })
    yield* puts("backlog", item, itemText("open"))
    expect(yield* opensAlone).toEqual([item])
  }).pipe(Effect.provide(layerRoom(["web"]))), 90_000)

describe("the first milestones", () => {
  for (const lines of each) {
    for (const way of StartWay.literals) {
      it.effect(`of a project of ${lines.length} that starts with \`${way}\` wake nobody for nothing, and m2 goes on while the owner has the trial of m1`, () =>
        Effect.gen(function*() {
          const request = Schema.decodeUnknownSync(DatedId)(yield* asksFor("Quiero armar las cenas de la semana."))
          const ask = yield* sends(request)
          yield* answers(ask)
          yield* closes(ask, yield* isShown, "Sí, así.")

          const shape = shapeOf(way)
          yield* puts("milestones", undefined, milestonesOf(shape, 2))
          const items = itemsOf(shape, web(request))
          for (const { id, text } of items) yield* puts("backlog", id, text)
          yield* takes(request, { items: items.map(({ id }) => id) })
          const [first, second] = items
          const waits = shape.items[0]!.state === "blocked"
          if (way === "thin") {
            if (first === undefined) throw new Error("Thin must have a first outcome")
            const manual = () => openChange("ver-cena", { item: first.id, kind: "feature" })
            const stillHeld = Effect.gen(function*() {
              expect(yield* opensAlone).toEqual([])
              expect(yield* refusal(manual())).toBe("item-not-ready")
            })
            yield* stillHeld
            yield* classify(request, "Tamaño: 1 (ver la cena de un día) | Riesgo: medio (la receta puede no decir sus cantidades) | Incertidumbre: comprobar la unidad que da la fuente")
            yield* stillHeld
            const asked = yield* one(cto, architecture, "ask", { slug: "ingredientes", problem: "Ana tiene que ver cada cantidad con la unidad de la fuente.", must_hold: ["La cantidad dice su unidad"], left_out: "Los otros días", items: [first.id] })
            const { id } = Schema.decodeUnknownSync(architectureContract.forms.ask.output)(asked)
            yield* stillHeld
            const result = "La fuente devuelve la unidad de cada cantidad."
            yield* one(cto, recordProgram, "log", { subject: first.id, decision: result, why: "El ensayo devuelve «250 g» junto al ingrediente.", evidence: "Resultado del ensayo de la fuente de recetas" })
            expect((yield* (yield* Records).decisionLog).find(({ subject }) => subject === first.id)).toMatchObject({ decision: result })
            yield* stillHeld
            yield* submits(architectOf(id), id, {
              text: "Leer la cantidad y su unidad de la misma respuesta."
            })
            expect(yield* one(cto, architecture, "decide", {
              slug: id, why: "El ensayo mostró la unidad junto a la cantidad, y la arquitectura evita mostrar la cantidad cuando falta la unidad."
            })).toMatchObject({ id, state: "decided" })
            yield* stillHeld
          }
          expect(yield* opensAlone).toEqual(waits ? [] : [first!.id])
          expect(yield* owedNow).toEqual(waits ? [expect.stringMatching(/^general-cto: pending .*Nothing can start in milestone m1/)] : [])

          // What it waited for arrived
          if (waits) yield* puts("backlog", first!.id, first!.opened)
          expect(yield* opensAlone).toEqual([first!.id])
          expect(yield* owedNow).toEqual([])

          const isDone = (its: typeof first) => puts("backlog", its!.id, its!.opened.replace("state: open", "state: done"))
          yield* isDone(first)
          expect(yield* owedNow).toEqual([closeM1])

          // Where m2 begins with an architecture, it is asked for and its item is `blocked` before the trial of m1 is asked
          const beginsWithArchitecture = shape.items[1]!.state === "blocked"
          if (beginsWithArchitecture) {
            yield* one(cto, architecture, "ask", { slug: "ingredientes-m2", problem: "Two sources give quantities in two ways", must_hold: ["A quantity has its unit"], left_out: "The rest", items: [second!.id] })
            expect((yield* (yield* Records).get("backlog", second!.id)).value.header.state).toBe("blocked")
            expect(yield* owedNow).toEqual([closeM1])
          }

          // The role tries it, and m2 goes on without waiting for the role or for the owner
          const { id: trial } = yield* one(cto, product, "ask", { slug: "prueba", for: "trial", milestone: "m1", what: "Ana arma las cenas de la semana" })
          expect(yield* owedNow).toEqual(beginsWithArchitecture ? [] : [expect.stringMatching(/^line-cto\/web: pending .*room on web/)])
          expect((yield* itemsNow).ready.map(({ item }) => item.id as string)).toEqual(beginsWithArchitecture ? [] : [second!.id])
          yield* puts("backlog", second!.id, second!.opened)
          expect(yield* opensAlone).toEqual([second!.id])
          // What it finds broken is a proposed item, and the end of m1 does not wait for it
          const found = first!.opened.replace(`id: ${first!.id}`, "id: WEB-009").replace("state: open", "state: proposed").replace("opens: itself", "opens: cto")
          yield* one(productOf(trial), recordProgram, "put", { kind: "backlog", id: "WEB-009", rev: 0, record: found })
          const answer = "Armé las cenas de una semana para 6 personas y salió la lista de compras. Prueba tú con tu familia. Se abre con `npm start`."
          yield* one(productOf(trial), product, "answer", { answer }, { filled: { id: trial } })
          expect((yield* sentOf("product.answered")).at(-1)).toMatchObject({ to: "controller", subject: trial, text: expect.stringContaining("6 personas") })
          const told = yield* chats(inbox, "only")
          expect(told).toEqual([expect.objectContaining({ class: "product", text: expect.stringContaining(answer), next: `mstack product close ${trial}` })])
          const [show] = yield* owedOf("show")
          expect(show).toMatchObject({ address: "controller", subject: trial })
          expect(yield* owed((duties) => duties.message(show!))).toMatchObject({ kind: "product.answered", body: { answer } })
          // The chat is woken for it until it was shown
          const { mark } = told[0]
          expect(yield* signals).toEqual([{ mark, wakes: true }])
          yield* chats(inbox, "only", { shown: mark })
          expect(yield* signals).toEqual([{ mark, wakes: false }])
          expect((yield* chat(progress, "only")).line).toContain(`(la prueba de «${shape.milestones[0]!.title}»)`)
          expect(yield* owedNow).toEqual([])
          expect(yield* opensAlone).toEqual([second!.id])

          // Any words of the owner answer it, and the general CTO closes the milestone with them
          const words = verdicts[StartWay.literals.indexOf(way) % 2]!
          yield* chat(product, "close", { id: trial, words })
          expect((yield* sentOf("product.closed")).at(-1)).toMatchObject({ to: "general-cto", subject: "m1", text: expect.stringContaining(words) })
          expect(yield* chats(inbox, "only")).toEqual([])
          const work = (yield* owedOf("pending")).find(({ address }) => address === cto)
          expect(work).toMatchObject({ address: cto, waits_for: null })
          expect(yield* owed(({ message }) => message(work!))).toMatchObject({ body: { text: expect.stringContaining(words) } })
          const [m1, ...later] = shape.milestones
          const closed = { ...m1!, state: "done" as const, evidence: [words] as const, lesson: "none" }
          yield* puts("milestones", undefined, milestonesOf({ milestones: [closed, ...later] }, 3))
          expect(yield* owedNow).toEqual([])

          // The request ends with its items, whatever is left of the milestone
          yield* isDone(second)
          const left = yield* owedNow
          expect(left).toHaveLength(2)
          expect(left).toContainEqual(closeM2)
          const workLeft = yield* owedOf("pending")
          expect(yield* owed(({ message }) => Effect.forEach(workLeft, message))).toContainEqual(
            expect.objectContaining({ to: cto, body: expect.objectContaining({ about: `request/${request}` }) }))
          yield* one(cto, requestProgram, "done", { id: request, evidence: ["Puse 6 personas y vi las cenas"] })
          expect(yield* owedNow).toEqual([closeM2])
        }).pipe(Effect.provide(layerRoom(lines))) as Effect.Effect<unknown>, 30_000)
    }
  }
})
