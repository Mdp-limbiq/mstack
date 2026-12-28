import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { chat, isShown, sheet } from "../../src/core/product/fixtures/talk.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { Address } from "../../src/core/schema/address.ts"
import { Records } from "../../src/core/services/records.ts"
import { Store } from "../../src/core/services/store.ts"
import { ownerText } from "../../src/owner-text/index.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import product from "../../src/programs/product.ts"
import request from "../../src/programs/request.ts"
import { call, gate, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { layerPlatform } from "../support/platform.ts"
import { defaultProject } from "../support/world.ts"
import { resultsOf } from "./case.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, roleIn, wasTold, worldOf } from "./team.ts"

// The owner and the product role talk a sheet through in the real dsh, in a project that never had one. The owner's side
// are the programs that their chat runs, over the same records and the same store. The model is a script.

const row = { model: "model-a", effort: "high", pool: "main" } as const
const cto = Address.make("general-cto")
const newWorld = worldOf({ project: { started_on: "2.0", roles: { ...defaultProject.roles, researcher: row, product: row } } })
type World = Effect.Success<typeof newWorld>
const layerOwner = (world: World) => Layer.mergeAll(layerRecords, ownerText("es"), layerPlatform({ home: world.home })).pipe(Layer.provideMerge(layerStoresOf(world)))

/** Sends to the product role each request that is confirmed, and reads the rest. */
const routes = ctoThat((asked) => {
  const said = asked.conversation.filter(({ kind }) => kind === "user").map(({ text }) => text).join("\n")
  const id = /request\.confirmed from controller, about ([\w-]+)/.exec(said)?.[1]
  if (id === undefined) return undefined
  return didWell(asked, "product_ask") === 0 ? call("product_ask", { slug: "cenas", for: "sheet", what: "La ficha de Facturas.", request: id }) : undefined
})
const role = (turns: (request: ModelRequest) => Step) => roleIn("product", "product", "La ficha de Facturas.", turns)

const confirms = Effect.fnUntraced(function*(text: string) {
  const { hash, id } = yield* chat(request, "draft", { text })
  yield* chat(request, "confirm", { id, text: hash })
  return id as string
})
/** The role answered as many times, and nobody of it works any more. */
const answered = (many: number) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.gen(function*() {
      const told = yield* store.rows("outbox", { kind: "product.answered" })
      const open = yield* store.row("session", { role: "product", state: { not: "ended" } })
      return told.length === many && open === undefined ? told[0]!.subject : undefined
    })))

it.live("three replies keep the owner's words whole, each wakes one session, and the close goes to the general CTO", () =>
  Effect.gen(function*() {
    const world = yield* newWorld
    const model = yield* makeModelServer({
      sessions: [
        routes,
        role((asked) => didWell(asked, "product_answer") > 0 ? say("The sheet is there.") : call("product_answer", sheet))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      const its = yield* confirms("Quiero armar las cenas de la semana para 6 personas con $80.")
      const id = yield* dsh.unlessItEnds(answered(1))
      const said = ["La A. Y $80 es lo que suelo gastar, `no` $8.", "Faltan los mercados:\n\n- Central\n- $80 cada uno", "¿Y si \"cocino\" 'por partes'? $(date) \\n %s"]
      for (const [at, words] of said.entries()) {
        const count = at + 2
        yield* isShown
        expect(yield* chat(product, "reply", { id, words })).toMatchObject({ id })
        yield* dsh.unlessItEnds(answered(count))
        const kept = (yield* (yield* Records).get("product-ask", id)).value.header
        expect(kept.replies?.map((one) => one.words)).toEqual(said.slice(0, at + 1))
        expect(kept.state).toBe("answered")
        // The one that it woke got them whole, and answered them
        const last = model.requestsOf("product").at(-1)!.conversation.filter(({ kind }) => kind === "user").map(({ text }) => text).join("\n")
        for (const its of words.split("\n")) expect(last).toContain(its)
        expect(yield* store.rows("session", { role: "product" })).toHaveLength(count)
      }
      yield* chat(product, "close", { id, text: yield* isShown, words: "Sí, de acuerdo: $80 así." })
      yield* dsh.unlessItEnds(store.waitFor(store.row("inbox", { address: cto, kind: "product.closed", state: "done" })))
      expect((yield* (yield* Records).get("product-ask", id)).value.header.closed).toMatchObject({
        by: "controller", words: "Sí, de acuerdo: $80 así.", text: sheet.text
      })
      expect(model.requestsOf("general-cto").at(-1)!.conversation.some(({ kind, text }) =>
        kind === "user" && text.includes(`product.closed from controller, about ${its}`) && text.includes("Sí, de acuerdo: $80 así."))).toBe(true)
      expect(yield* store.rows("session", { role: "product" })).toHaveLength(4)
      expect(yield* store.rows("outbox", { kind: "product.replied" })).toHaveLength(3)
      expect(resultsOf(model, "product").filter((text) => /^(refused|error)/i.test(text))).toEqual([])
      expect(yield* store.rows("flag")).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerOwner(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)

it.live("withdrawing the only request of a sheet ends the session that writes it", () =>
  Effect.gen(function*() {
    const world = yield* newWorld
    const thinks = gate()
    const model = yield* makeModelServer({ sessions: [routes, role(() => say("I think.", { hold: thinks }))] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      const its = yield* confirms("Quiero armar las cenas.")
      yield* dsh.unlessItEnds(thinks.arrived)
      yield* chat(request, "withdraw", { id: its })
      yield* dsh.unlessItEnds(store.waitFor(Effect.gen(function*() {
        const [session, other] = yield* store.rows("session", { role: "product" })
        const waits = yield* store.row("inbox", { state: "waiting", kind: "product.replied" })
        expect(other).toBeUndefined()
        return session?.state === "ended" && waits === undefined ? true : undefined
      })))
      const [ask] = (yield* world.git("ls-tree", "--name-only", "mstack/records", "product/asks/")).split("\n")
      expect(yield* world.git("show", `mstack/records:${ask}`)).toContain("state: dropped")
      expect(yield* store.rows("outbox", { kind: "product.closed" })).toMatchObject([{ address: cto }])
      expect(yield* dsh.log).not.toContain("abandoned the change")
      yield* thinks.open
      expect(yield* store.rows("outbox", { kind: "product.answered" })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerOwner(world)))
  }).pipe(Effect.provide(layerSystem)), 180_000)
