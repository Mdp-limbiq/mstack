import { Effect, Layer } from "effect"
import { Guidance } from "../../../src/core/services/guidance.ts"
import { mstackPlugin } from "../../../src/dsh/index.ts"
import { layerGuidance } from "../guidance.ts"
import { layerParts } from "../layer.ts"
import { loadProgram } from "../../../src/programs/index.ts"

export const now = "- You owe nothing now."

const guidance = Layer.effect(Guidance, Effect.gen(function*() {
  const short = yield* Guidance
  return {
    ...short,
    brief: (address, has) => Effect.map(short.brief(address, has), (brief) => ({ ...brief, turn: now }))
  }
})).pipe(Layer.provide(layerGuidance))

export const { apply, inject, name } = mstackPlugin({ layer: Layer.merge(layerParts, guidance), load: loadProgram })
export { accounts, guides, search, shell } from "../../../src/dsh/index.ts"
