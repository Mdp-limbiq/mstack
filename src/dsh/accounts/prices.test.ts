import { resolveAdapterOptions } from "@deepseek-ai/dsh-llm-deepseek"
import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { cataloguePrices, withPrices } from "../../core/accounts/prices.ts"
import { assetPath } from "../../core/program/assets.ts"
import { readYamlFile, yamlFiles } from "../../core/schema/machine/index.ts"
import { loadLibrary, modelsOf } from "./pi.ts"

const keys = Effect.map(
  Effect.fromResult(readYamlFile(yamlFiles.providers, readFileSync(assetPath("providers.yaml"), "utf8"))),
  ({ providers }) => providers.filter(({ sign_in }) => sign_in === "key")
)

describe("the prices and the models that dsh reaches", () => {
  it.effect("each model that the adapter of a key serves has a price", () =>
    Effect.gen(function*() {
      const all = yield* keys
      expect(all.length).toBeGreaterThan(3)
      for (const provider of all) {
        const { prices } = yield* withPrices(provider)
        const served = provider.reached_by.adapter === "dsh"
          ? resolveAdapterOptions({}).models.map(({ id }) => id)
          : (yield* modelsOf(provider)).map(({ id }) => id)
        expect(served.length).toBeGreaterThan(0)
        expect(served.filter((id) => !Object.hasOwn(prices!, id)), provider.id).toEqual([])
      }
    }))

  // The file of one provider is read, because all of them take 40 times longer. A version that moves it, or that writes a
  // price in another way, is seen here
  it.effect("the file that is read has what the library says of every provider that it has", () =>
    Effect.gen(function*() {
      const { builtinProviders, getBuiltinModels } = yield* loadLibrary("providers/all")
      const [some] = yield* keys
      for (const { id } of builtinProviders()) {
        const read = yield* cataloguePrices({ cache: some!.cache, reached_by: { adapter: "pi-ai", provider: id } })
        const whole = getBuiltinModels(id as never) as unknown as ReadonlyArray<{ readonly id: string; readonly cost: { readonly input: number; readonly output: number; readonly tiers?: ReadonlyArray<object> } }>
        const priced = whole.filter(({ cost }) => cost.input > 0 && cost.output > 0)
        expect(read, id).toBeDefined()
        expect(Object.entries(read!).map(([model, { input, output, tiers }]) => [model, input, output, tiers?.length]), id)
          .toEqual(priced.map((one) => [one.id, one.cost.input, one.cost.output, one.cost.tiers?.length]))
      }
    }))
})
