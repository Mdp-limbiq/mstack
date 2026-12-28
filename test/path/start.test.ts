import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Schema } from "effect"
import { itemsOf, milestonesOf, shapeOf, StartWay } from "../../src/core/guidance/fixtures/start-shapes.ts"
import { sheetFile } from "../../src/core/product/fixtures/files.ts"
import { chat, chats, isShown, sheet } from "../../src/core/product/fixtures/talk.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Records } from "../../src/core/services/records.ts"
import { Store } from "../../src/core/services/store.ts"
import { ownerText } from "../../src/owner-text/index.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import inbox from "../../src/programs/inbox.ts"
import product from "../../src/programs/product.ts"
import request from "../../src/programs/request.ts"
import { call, gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { layerPlatform } from "../support/platform.ts"
import { defaultProject } from "../support/world.ts"
import type { World } from "../support/world.ts"
import { resultsOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, roleIn, wasTold, worldOf } from "./team.ts"

// A new project in the real dsh, from what the owner asks for to its first milestone, once for each way to start. The
// owner's side are the programs that their chat runs. The model is a script: it takes the way from the sheet that it reads
// and the shape from the guide that it opens, so what is wrong in one of the two shows here.

const row = { model: "model-a", effort: "high", pool: "main" } as const
const project = { started_on: "2.0" as const, roles: { ...defaultProject.roles, researcher: row, architect: row, product: row } }
const newWorld = worldOf({ project })
const layerOwner = (world: World) => Layer.mergeAll(layerRecords, ownerText("es"), layerPlatform({ home: world.home })).pipe(Layer.provideMerge(layerStoresOf(world)))

const families = ["¿Qué dan los recetarios?", "¿Qué dan los mercados?"]
/** What the last call of a tool about something gave to this session. */
const gave = ({ conversation }: ModelRequest, tool: string, about: string): string => {
  const asked = conversation.findLast((one) => one.kind === "call" && one.tool === tool && one.text.includes(about))
  return conversation.find((one) => one.kind === "result" && one.id === asked?.id)?.text ?? ""
}

/** What the general CTO does, one call after the other. */
const starts = (asked: ModelRequest): Step | undefined => {
  const said = asked.conversation.filter(({ kind }) => kind === "user").map(({ text }) => text).join("\n")
  const its = /request\.confirmed from controller, about ([\w-]+)/.exec(said)?.[1]
  if (its === undefined) return undefined
  if (didWell(asked, "product_ask") === 0) return call("product_ask", { slug: "ingredientes", for: "sheet", what: "La ficha de Facturas.", request: its })
  if (!wasTold(asked, "product.closed from controller")) return undefined

  if (didWell(asked, "skill") === 0) return call("skill", { name: "start-a-project" })
  for (const kind of ["product", "milestones"]) if (didWell(asked, "record_get", kind) === 0) return call("record_get", { kind })
  const way = Schema.decodeUnknownSync(StartWay)(/Empecemos por ahí: ([\w-]+)\./.exec(gave(asked, "record_get", "product"))?.[1])
  const shape = shapeOf(way, gave(asked, "skill", "start-a-project"))
  if (didWell(asked, "record_put", "milestones") === 0) return call("record_put", { kind: "milestones", rev: 1, record: milestonesOf(shape, 2) })
  const items = itemsOf(shape, { line: "web", request: its })
  for (const { id, text } of items) if (didWell(asked, "record_put", id) === 0) return call("record_put", { kind: "backlog", id, rev: 0, record: text })
  if (didWell(asked, "request_take", items[0]!.id) === 0) return call("request_take", { id: its, items: items.map(({ id }) => id) })

  // What its part of the guide says to find out, and what follows when it is there
  if (way !== "thin") {
    if (didWell(asked, "research_ask") === 0) {
      const enough = shape.enough ?? "one source of each"
      return call("research_ask", { questions: families.map((question) => ({ question: `${question} What each place shows. Enough: ${enough}`, known: "nothing" })) })
    }
    if (!families.every((_, at) => wasTold(asked, `Fuente ${at + 1}.`))) return undefined
  }
  const [first] = items
  if ((way === "data" || way === "thin") && didWell(asked, "architecture_ask") === 0) {
    return call("architecture_ask", {
      slug: "ingredientes",
      problem: way === "thin" ? "Ana necesita ver la cena real de un día con sus cantidades" : "Two sources give quantities in two ways",
      must_hold: ["A quantity has its unit"],
      left_out: way === "thin" ? "Los otros días" : "The screen",
      items: [first!.id]
    })
  }
  return way === "sources-screen-wire" && didWell(asked, "record_put", first!.id) === 1
    ? call("record_put", { kind: "backlog", id: first!.id, rev: 1, record: first!.opened })
    : undefined
}

describe("a new project", () => {
  for (const way of StartWay.literals) {
    it.live(`that the owner starts with \`${way}\` has its sheet and an m1 with that shape`, () =>
      Effect.gen(function*() {
        const world = yield* newWorld
        const works = gate()
        const isAnswered = (tool: string, step: Step) => (asked: ModelRequest) => didWell(asked, tool) > 0 ? say("It is there.") : step
        const model = yield* makeModelServer({
          sessions: [
            ctoThat(starts),
            roleIn("product", "product", "La ficha de Facturas.", isAnswered("product_answer", call("product_answer", sheet))),
            ...families.map((question, at) =>
              roleIn(`researcher ${at + 1}`, "researcher", question, isAnswered("research_answer",
                call("research_answer", { answer: `Fuente ${at + 1}. Los ingredientes y las cantidades.` })))),
            roleIn("architect", "architect", "", () => say("I think.", { hold: works })),
            roleIn("writer", "writer", "", () => say("I begin.", { hold: works }))
          ]
        })
        yield* Effect.gen(function*() {
          const store = yield* Store
          const records = yield* Records
          const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
          const { hash, id: its } = yield* chat(request, "draft", { text: "Quiero armar las cenas de la semana." })
          yield* chat(request, "confirm", { id: its, text: hash })

          // The draft. The way is not chosen yet, and nothing is built
          const answered = yield* dsh.unlessItEnds(store.waitFor(store.row("outbox", { kind: "product.answered" })))
          expect((yield* records.get("product")).value.header).toMatchObject({ state: "draft", closed: null })
          expect((yield* records.get("milestones")).value.header.milestones).toMatchObject([{ id: "m1", title: "Se puede facturar" }])
          expect(yield* records.list("backlog")).toEqual([])
          const words = `Sí, así. Empecemos por ahí: ${way}.`
          yield* chat(product, "close", { id: answered.subject, text: yield* isShown, words })

          // The last thing of each one: who works in the first item of m1, or in what it waits for
          const awaitsArchitecture = way === "data" || way === "thin"
          const session = yield* dsh.unlessItEnds(store.waitFor(store.row("session", { role: awaitsArchitecture ? "architect" : "writer" })))
          yield* dsh.unlessItEnds(works.arrived)
          // A writer may begin before the general CTO said the rest
          const looks = way === "thin" ? 0 : families.length
          yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
            const { state } = (yield* records.get("request", its)).value.header
            return state === "taken" && (yield* records.list("research")).length === looks ? true : undefined
          })))
          expect((yield* records.get("product")).value.header).toMatchObject({ state: "closed", closed: { words, by: "controller" } })
          const shape = shapeOf(way)
          expect((yield* records.get("milestones")).value.header.milestones).toMatchObject(shape.milestones)
          const backlog = (yield* records.list("backlog")).map(({ value: { header } }) => header)
          const isOpenedLater = way === "sources-screen-wire"
          expect(backlog).toMatchObject(shape.items.map(({ blocked_by = null, title: _, ...one }) =>
            one.milestone === "m1" && isOpenedLater ? { milestone: "m1", kind: one.kind, state: "open", opens: "itself" } : { ...one, blocked_by }))
          expect((yield* records.get("request", its)).value.header).toMatchObject({ state: "taken", items: backlog.map(({ id }) => id) })

          const changes = yield* store.rows("change")
          if (awaitsArchitecture) {
            const architectures = (yield* records.list("architecture")).map(({ value }) => value.header)
            expect(architectures).toMatchObject([{ items: ["WEB-001"], state: "drafting" }])
            expect(changes).toEqual([])
            expect(yield* store.rows("session", { role: "writer" })).toEqual([])
            const [prompt] = model.requestsOf("architect")
            expect(prompt?.system).toContain(`/product.md\` (closed)`)
          } else {
            expect(changes).toMatchObject([{ item: "WEB-001", kind: shape.items[0]!.kind }])
            expect(session.address).toBe(`writer/${changes[0]!.name}`)
          }
          expect(model.requestsOf("general-cto")[0]!.system).toContain("there is none yet")
          expect(resultsOf(model, "general-cto").filter((text) => /^(refused|error)/i.test(text))).toEqual([])
          expect(yield* store.rows("flag")).toEqual([])
          expect(model.unexpected).toEqual([])
          yield* works.open
        }).pipe(Effect.provide(layerOwner(world)))
      }).pipe(Effect.provide(layerSystem)), 180_000)
  }
})

const itsRequest = "2026-12-24-cenas"
const mockup = shapeOf("screen")
const [built, next] = itemsOf(mockup, { line: "web", request: itsRequest })
/** The owner closed the sheet, and the mockup of m1 is there. */
const isBuilt = {
  ...sheetFile({ start: "screen" }),
  "milestones.yaml": milestonesOf(mockup, 1),
  [`backlog/${built!.id}.md`]: built!.text.replace("state: open", "state: done"),
  [`backlog/${next!.id}.md`]: next!.text,
  [`requests/${itsRequest}.md`]: `---\n${
    printYaml({
      format: "2.0",
      rev: 1,
      state: "taken",
      items: [built!.id, next!.id],
      limit: null,
      limit_draft: null,
      evidence: null,
      tried: null
    })
  }---\n## Pedido\n\nQuiero armar las cenas de la semana.\n`
}
const tried = "Armé las cenas de una semana para 6 personas y llegué a la lista de compras. Prueba tú con tu familia. Se abre con `npm start`."
const endsWithTrial = (words: string) => (asked: ModelRequest): Step | undefined => {
  // What comes next is prepared, so it opens by itself
  if (didWell(asked, "record_put", next!.id) === 0) return call("record_put", { kind: "backlog", id: next!.id, rev: 1, record: next!.opened })
  if (didWell(asked, "product_ask") === 0) return call("product_ask", { slug: "prototipo", for: "trial", milestone: "m1", what: "Ana arma las cenas de la semana." })
  if (!wasTold(asked, words)) return undefined
  const [m1, ...later] = mockup.milestones
  const closed = { ...m1!, state: "done" as const, evidence: [words] as const, lesson: "none" }
  return didWell(asked, "record_put", "milestones") === 0 ? call("record_put", { kind: "milestones", rev: 1, record: milestonesOf({ milestones: [closed, ...later] }, 2) }) : undefined
}
/** An account takes one turn at a time, and a writer works while the product role tries the milestone. */
const twoAccounts = { ...project, roles: { ...project.roles, writer: { ...row, pool: "second" } } } as const

for (const words of ["La abrí y me sirve así.", "Con que la haya probado el PM ya alcanza."]) it.live(`a milestone is tried by the product role and closed with the owner's words, and the next one goes on meanwhile: ${words}`, () =>
  Effect.gen(function*() {
    const world = yield* worldOf({ project: twoAccounts, records: isBuilt })
    const tries = gate()
    const works = gate()
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(endsWithTrial(words)),
        roleIn("product", "product", "", (asked) =>
          didWell(asked, "product_answer") > 0 ? say("It is there.") : call("product_answer", { answer: tried }, { hold: tries })),
        roleIn("writer", "writer", "", () => say("I begin.", { hold: works }))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const records = yield* Records
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      const milestones = Effect.map(records.get("milestones"), ({ value }) => value.header.milestones)
      // The role has not answered yet, and the item of m2 has its writer
      yield* dsh.unlessItEnds(tries.arrived)
      yield* dsh.unlessItEnds(works.arrived)
      expect(yield* store.rows("change")).toMatchObject([{ item: next!.id }])
      expect(yield* milestones).toMatchObject([{ id: "m1", state: "open" }, { id: "m2", state: "open" }])

      yield* tries.open
      const { address, subject: id } = yield* dsh.unlessItEnds(store.waitFor(store.row("outbox", { kind: "product.answered" })))
      expect(address).toBe("controller")
      expect((yield* chats(inbox, "only")).filter((one) => one.class === "product")).toMatchObject([{ text: expect.stringContaining(tried), next: `mstack product close ${id}` }])
      yield* chat(product, "close", { id, words })
      yield* dsh.unlessItEnds(store.waitFor(Effect.map(milestones, ([m1]) => m1!.state === "done" ? true : undefined)))
      expect((yield* milestones)[0]).toMatchObject({ id: "m1", evidence: [words] })
      expect(yield* store.rows("outbox", { kind: "duty.escalated" })).toEqual([])
      expect(model.requestsOf("general-cto").some((one) => wasTold(one, "you still owe this"))).toBe(false)
      expect(resultsOf(model, "general-cto").filter((text) => /^(refused|error)/i.test(text))).toEqual([])
      expect(model.unexpected).toEqual([])
      yield* works.open
    }).pipe(Effect.provide(layerOwner(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)
