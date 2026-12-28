import { expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { layerPlatform } from "../../../test/support/platform.ts"
import { infrastructureState } from "../../../test/support/world.ts"
import { answers, asksFor, asksSheet, closes, headerOf, isShown, replies, sends, sheet, started, takes } from "../product/fixtures/talk.ts"
import { pathHeading } from "../schema/records/product.ts"
import { Store } from "../services/store.ts"
import { layerTeam, news } from "../stages/fixtures/team.ts"
import { eventsOfRecords } from "./state.ts"

// The target is built on the path of the sheet, that only the owner's close makes true.

const test = (name: string, body: Effect.Effect<unknown, unknown, any>, files: Readonly<Record<string, string>> = {}) =>
  it.effect(name, () =>
    (body as Effect.Effect<unknown>).pipe(
      Effect.provide(Layer.merge(layerTeam({ realRecords: true, world: { records: { ...started, "infrastructure/state.md": infrastructureState(), ...files } } }), layerPlatform({ home: "/home" })) as any)
    ) as Effect.Effect<unknown>, 90_000)

const withPath = (path: string) => ({ text: sheet.text.replace(`## ${pathHeading}\n\nNinguna.`, `## ${pathHeading}\n\n${path}`) })
const told = Effect.map(news("product"), (all) => all.filter(({ kind }) => kind === "goal.changed").map(({ body, to }) => ({ to, ...(body as object) })))

test("`product close` with another path wakes who answers for infrastructure, and a draft wakes nobody", Effect.gen(function*() {
  const id = yield* sends(yield* asksFor("Quiero armar las cenas de la semana para 6 personas."))
  yield* answers(id, withPath("Diez personas."))
  yield* replies(id, "Van a ser cien")
  yield* answers(id, withPath("Cien personas."))
  expect(yield* told).toEqual([])
  yield* closes(id, yield* isShown, "Sí, así.")
  // Beside the first draft, that a target may be asked for from
  expect(yield* told).toMatchObject([{ to: "infrastructure-cto", was: "Diez personas.", is: "Cien personas.", by: "controller" }])

  // Closed again with the same path
  const other = yield* asksFor("Quiero marcar alergias.")
  const { id: same } = yield* asksSheet(other, "alergias")
  yield* answers(same, withPath("Cien personas."))
  yield* closes(same, yield* isShown)
  expect(yield* headerOf("product")).toMatchObject({ state: "closed" })
  expect(yield* told).toEqual([])

  // And with another one, beside what they closed before
  const last = yield* asksFor("Quiero que lo use todo el país.")
  const { id: larger } = yield* asksSheet(last, "todos")
  yield* answers(larger, withPath("Todo el país."))
  yield* closes(larger, yield* isShown)
  expect(yield* told).toMatchObject([{ was: "Cien personas.", is: "Todo el país." }])

  // A program that was cut before it said so, or a store that was made again
  yield* Effect.flatMap(Store, (store) =>
    store.transaction((tx) => Effect.forEach(["infra_event", "outbox"] as const, (name) => tx.remove(name, {}), { discard: true })))
  expect((yield* eventsOfRecords).map(({ kind, subject }) => [kind, subject])).toEqual([["goal.changed", "product"], ["goal.changed", "product"]])
}))
