import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { readFileSync } from "node:fs"
import { assetPath } from "../program/assets.ts"
import { readYamlFile, yamlFiles } from "../schema/machine/index.ts"
import type { ModelPrice, Provider } from "../schema/machine/index.ts"
import { providers as someProviders } from "../records/fixtures/machine.ts"
import { costOfRequest } from "./monthly.ts"
import { cataloguePrices, ratesFor, withPrices } from "./prices.ts"

// The catalogue here is the installed one. When a new version changes what is asked here, somebody has to look at it.

const readShipped = Effect.map(Effect.fromResult(readYamlFile(yamlFiles.providers, readFileSync(assetPath("providers.yaml"), "utf8"))), ({ providers }) => providers)
const some = (more: object) => ({ ...someProviders.providers[1]!, prices: null, ...more }) as unknown as Provider
const at = (provider: string) => ({ reached_by: { adapter: "pi-ai", provider } })
const priceOnly = ({ read: _r, source: _s, why: _w, window: _n, ...price }: ModelPrice) => price
const million = 1_000_000

/** The figures of a price and of its tiers, each one in its place. */
const figuresOf = ({ tiers = [], ...price }: ModelPrice) =>
  [price, ...tiers].map(({ cached, input, output, written }) => [input, output, cached ?? input, written ?? input])

describe("providers.yaml beside the catalogue", () => {
  it.effect("corrects only these, and one that is equal to the catalogue has to be taken out", () =>
    Effect.gen(function*() {
      const all: Array<readonly [string, string, readonly [number, number] | null, readonly [number, number]]> = []
      for (const provider of yield* readShipped) {
        const catalogue = yield* cataloguePrices(provider)
        for (const [model, price] of Object.entries(provider.prices ?? {})) {
          const its = catalogue?.[model]
          expect(its && priceOnly(its), `${provider.id}: ${model} is already so in the catalogue`).not.toEqual(priceOnly(price))
          expect([price.source, price.read, price.why], `${provider.id}: ${model} says its page, its day and why`).toEqual([expect.any(String), expect.any(String), expect.any(String)])
          all.push([provider.id, model, its === undefined ? null : [its.input, its.output], [price.input, price.output]])
          // What is counted is never short: a price that went down waits until the catalogue has it
          if (its !== undefined) {
            const [ours, theirs] = [figuresOf(price), figuresOf(its)]
            theirs.forEach((figures, tier) => figures.forEach((figure, one) => expect(ours[tier]?.[one], `${provider.id}: ${model}`).toBeGreaterThanOrEqual(figure)))
          }
        }
      }
      expect(all).toEqual([
        ["openai-key", "gpt-5.6-sol", [4, 20], [5, 30]],
        ["google-key", "gemini-4-carbon", [4, 20], [5, 20]],
        ["google-key", "gemini-4-argon", [4, 20], [5, 20]],
        ["google-key", "gemini-4-neon", [3, 15], [3.75, 15]],
        ["google-key", "gemini-4-hydrogen", [1.5, 7.5], [1.875, 7.5]],
        ["google-key", "gemini-helium", [1.5, 7.5], [1.875, 7.5]],
        ["google-key", "gemma-4-26b-a4b-it", null, [0, 0]],
        ["google-key", "gemma-4-31b-it", null, [0, 0]]
      ])
    }))

  it.effect("every key has the prices of its provider, with the ones of a long request and of a long time in the cache", () =>
    Effect.gen(function*() {
      const all = new Map((yield* Effect.forEach(yield* readShipped, withPrices)).map((one) => [one.id as string, one.prices]))
      expect(all.get("chatgpt-plan")).toBeNull()
      expect(all.get("openai-key")!["gpt-5.6-sol"]).toMatchObject({ input: 5, tiers: [{ over: 272_000, input: 10, output: 45 }], window: 272_000, read: "2026-12-24" })
      expect(all.get("openai-key")!["gpt-6.1-terra"]).toEqual({
        input: 1, cached: 0.05, written: 1.25, written_long: 2.5, output: 5,
        tiers: [{ over: 272_000, input: 2, cached: 0.1, written: 2.5, written_long: 5, output: 7.5 }],
        window: 272_000
      })
      // It pays nothing apart to write in the cache
      expect(all.get("openai-key")!["gpt-5.1"]).toEqual({ input: 1.25, cached: 0.125, output: 10, window: 400_000 })
      expect(all.get("anthropic-key")!["claude-haiku-5-5"]).toEqual({
        input: 0.1, cached: 0.01, written: 0.125, written_long: 0.2, output: 0.5,
        tiers: [{ over: 100_000, input: 0.5, cached: 0.05, written: 0.625, written_long: 1, output: 2.5 }],
        window: 1_000_000
      })
      expect(all.get("google-key")!["gemini-3.1-pro-preview"]).toMatchObject({ input: 2, output: 12, tiers: [{ over: 200_000, input: 4, cached: 0.4, output: 18 }] })
      expect(all.get("deepseek-key")!["deepseek-v4-pro"]).toMatchObject({ input: 1.32, cached: 0.044, output: 3.96 })
    }))

  it.effect("the model that a general CTO starts with has a price", () =>
    Effect.gen(function*() {
      for (const provider of yield* Effect.forEach(yield* readShipped, withPrices)) {
        if (provider.sign_in === "key") expect(provider.prices, provider.id).toHaveProperty([provider.starts_with!])
      }
    }))
})

describe("the price of a model", () => {
  it.effect("a row of the owner needs no price, and what it says goes over the catalogue", () =>
    Effect.gen(function*() {
      const none = yield* withPrices(some(at("xai")))
      expect(none.prices!["grok-4.5"]!.input).toBeGreaterThan(0)
      const own = yield* withPrices(some({ ...at("xai"), prices: { "of-mine": { input: 7, output: 8 }, "grok-4.5": { input: 90, output: 91 } } }))
      expect(Object.keys(own.prices!).slice(0, 2)).toEqual(["of-mine", "grok-4.5"])
      expect(own.prices!["grok-4.5"]).toEqual({ input: 90, output: 91, window: none.prices!["grok-4.5"]!.window })
    }))

  it.effect("a plan, and a provider that the catalogue does not have, keep what their row says", () =>
    Effect.gen(function*() {
      expect((yield* withPrices(some({ ...at("openai"), sign_in: "browser" }))).prices).toBeNull()
      for (const name of ["any", "../openai", "constructor"]) {
        expect((yield* withPrices(some(at(name)))).prices, name).toBeNull()
        expect((yield* withPrices(some({ ...at(name), prices: { "model-a": { input: 1, output: 2 } } }))).prices).toEqual({ "model-a": { input: 1, output: 2 } })
      }
    }))

  it.effect("a 0 in the catalogue is not free: it is a price that is not known", () =>
    Effect.gen(function*() {
      const prices = (yield* cataloguePrices(some(at("google"))))!
      expect(Object.keys(prices).filter((model) => model.startsWith("gemma"))).toEqual([])
      const cached = (yield* cataloguePrices(some(at("openai"))))!["gpt-5.4-pro"]!
      expect(cached).not.toHaveProperty("cached")
      expect(costOfRequest({ in: 0, cached: 10_000, written: 0, out: 0 }, cached)).toBeCloseTo(0.3, 9)
    }))
})

describe("a request over a tier", () => {
  const price: ModelPrice = { input: 1, cached: 0.1, output: 5, tiers: [{ over: 200, input: 4, output: 9 }, { over: 100, input: 2, cached: 0.2, written: 3, output: 7 }] }

  it("pays all of it at the price of the last one that it passed, and the tokens of the cache are of its length", () => {
    expect([0, 100, 101, 200, 201].map((tokens) => ratesFor(price, tokens).input)).toEqual([1, 1, 2, 2, 4])
    expect(costOfRequest({ in: 40, cached: 30, written: 30, out: 1000 }, price) * million).toBeCloseTo(40 + 3 + 30 + 5000, 6)
    expect(costOfRequest({ in: 40, cached: 31, written: 30, out: 1000 }, price) * million).toBeCloseTo(80 + 6.2 + 90 + 7000, 6)
    // The last one has no price of the cache, and it does not take the cheaper one of another tier
    expect(costOfRequest({ in: 1, cached: 200, written: 0, out: 0 }, price) * million).toBeCloseTo(804, 6)
  })
})
