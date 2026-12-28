import { Effect, Schema } from "effect"
import { Unavailable } from "../schema/errors.ts"
import { Amount, Positive } from "../schema/ids.ts"
import type { ModelPrice, Provider, Rates } from "../schema/machine/index.ts"

// What each model costs with a key. The prices are the ones of the catalogue of the library that reaches the
// models, and a row of `providers.yaml` corrects the ones that its provider says otherwise. This is the only place that
// reads the catalogue to count.

const Cost = { input: Amount, output: Amount, cacheRead: Amount, cacheWrite: Amount }
type Cost = Schema.Schema.Type<Schema.Struct<typeof Cost>>

const Model = Schema.Struct({
  id: Schema.String,
  type: Schema.String,
  contextWindow: Positive,
  cost: Schema.Struct({ ...Cost, tiers: Schema.optional(Schema.Array(Schema.Struct({ ...Cost, inputTokensAbove: Positive }))) })
})
const readModels = Schema.decodeUnknownEffect(Schema.Array(Model))

type Prices = Readonly<Record<string, ModelPrice>>

/** The catalogue has a 0 for what has no price of its own, and for what it does not know. */
const ratesOf = ({ cacheRead, cacheWrite, input, output }: Cost, long: number | null | undefined): Rates => ({
  input,
  ...(cacheRead > 0 && { cached: cacheRead }),
  ...(cacheWrite > 0 && { written: cacheWrite }),
  // It is not in the catalogue. The row has it, as a part of the input
  ...(cacheWrite > 0 && long != null && { written_long: Number((input * long).toFixed(6)) }),
  output
})

/** Undefined when nothing says that it is free: a 0 may be a price that nobody looked up. */
const priceOf = ({ contextWindow, cost }: typeof Model.Type, long: number | null | undefined): ModelPrice | undefined =>
  cost.input === 0 || cost.output === 0 ? undefined : {
    ...ratesOf(cost, long),
    ...(cost.tiers !== undefined && { tiers: cost.tiers.map((tier) => ({ over: tier.inputTokensAbove, ...ratesOf(tier, long) })) }),
    window: contextWindow
  }

type Models = ReadonlyArray<typeof Model.Type>
const known = new Map<string, Models | undefined>()

const library = "@earendil-works/pi-ai"
/** With its name in a variable it stays out of the bundle, as in `src/dsh/accounts/pi.ts`. */
const bring = (name: string) =>
  Effect.tryPromise({ try: () => import(name) as Promise<Readonly<Record<string, object>>>, catch: (error) => error as Error & { readonly code?: string } })

/** The file of a provider, that the library exports, has a list for each kind of model. Undefined: it has no such provider. */
const load = Effect.fnUntraced(function*(provider: string) {
  if (known.has(provider) || !/^[a-z0-9-]+$/.test(provider)) return known.get(provider)
  const name = `${library}/providers/${provider}.models`
  const file = yield* bring(name).pipe(
    // A library that is not there is said, and is not taken for a provider that nobody knows
    Effect.catchIf(({ code }) => code === "ERR_MODULE_NOT_FOUND", () => Effect.as(bring(`${library}/models`), undefined)),
    Effect.mapError(({ message }) => new Unavailable({ needs: name, says: message }))
  )
  const all = Object.values(file ?? {}).flatMap((models) => Object.values(models) as ReadonlyArray<{ readonly type?: unknown }>)
  const models = file && (yield* readModels(all.filter(({ type }) => type === "chat")).pipe(
    Effect.mapError(({ message }) => new Unavailable({ needs: name, says: `its prices are written in another way: ${message}` }))
  ))
  known.set(provider, models)
  return models
})

/** What the catalogue says, with no correction. */
export const cataloguePrices = Effect.fnUntraced(function*({ cache, reached_by }: Pick<Provider, "cache" | "reached_by">) {
  const models = yield* load(reached_by.provider)
  return models && (Object.fromEntries(models.flatMap((model) => {
    const price = priceOf(model, cache.write_long)
    return price === undefined ? [] : [[model.id, price]]
  })) as Prices)
})

/** The row with the price of every model. A plan has none: nobody pays its tokens. */
export const withPrices = Effect.fnUntraced(function*(provider: Provider) {
  if (provider.sign_in !== "key") return provider
  const all = yield* cataloguePrices(provider)
  if (all === undefined) return provider
  const own = Object.fromEntries(
    Object.entries(provider.prices ?? {}).map(([model, price]) => {
      const window = price.window ?? all[model]?.window
      return [model, { ...price, ...(window !== undefined && { window }) }]
    })
  )
  // The ones that somebody wrote go first
  return { ...provider, prices: { ...own, ...all, ...own } } satisfies Provider
})

/** With so many tokens in one request, the ones of the cache too, all of it goes at the price of the last tier that it passed.
 * `calculateCost` of pi-ai does not serve: it charges nothing for what was read from the cache when the catalogue has no price of it. */
export const ratesFor = (price: ModelPrice, tokens: number): Rates =>
  (price.tiers ?? []).filter(({ over }) => tokens > over).toSorted((a, b) => b.over - a.over)[0] ?? price
