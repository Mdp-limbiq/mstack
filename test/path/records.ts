import { Effect, Layer } from "effect"
import { Place } from "../../src/core/program/place.ts"
import { layerRecords as layerReal } from "../../src/core/records/index.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Records } from "../../src/core/services/records.ts"
import { Store } from "../../src/core/services/store.ts"
import { cutHere } from "./cut-here.ts"

/** The ones of the product. A test can cut a merge here, when the base has the change and nothing else says so, or a tool of the CTO. */
export const layerRecords = Layer.effect(Records, Effect.gen(function*() {
  const its = yield* Records
  const context = yield* Effect.context<Files | Place | Store>()
  const cut = (where: Parameters<typeof cutHere>[0]) => Effect.orDie(Effect.provide(cutHere(where), context))
  /** The intent of the program is there, and its record is not. */
  const cutProduct = ({ records: [first] = [] }: Parameters<Records["Service"]["write"]>[0]) =>
    first?.kind === "product-ask" ? cut(first.rev === 0 ? "before the record of product ask" : "before the record of product answer") : Effect.void
  return {
    ...its,
    write: (edits) => Effect.andThen(edits.by === "merge" ? cut("before the end") : cutProduct(edits), its.write(edits))
  }
})).pipe(Layer.provide(layerReal))
