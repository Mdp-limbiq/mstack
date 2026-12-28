import { Schema } from "effect"
import { Amount, Day, Format, Positive, ProviderId, Slug, Text } from "../ids.ts"

// `providers.yaml`: what each provider of models allows and needs. Data, and no code names one.

const Price = Schema.NullOr(Amount)

/** Something that the owner has to say yes to, once. The words of each one are in the text for the owner. */
export const Consent = Slug

export const LeftReader = Schema.Struct({
  /** The name of a reader: `src/dsh/accounts/left/<source>.ts`. */
  source: Slug,
  gives: Schema.NonEmptyArray(Slug),
  needs: Text,
  /** With what it was read. */
  version: Text
})
export type LeftReader = typeof LeftReader.Type

/** USD for each million of tokens. What the cache has no price for costs as any other input. */
const rates = {
  input: Amount,
  cached: Schema.optionalKey(Price),
  written: Schema.optionalKey(Price),
  written_long: Schema.optionalKey(Price),
  output: Amount
}
export type Rates = Schema.Schema.Type<Schema.Struct<typeof rates>>

export const ModelPrice = Schema.Struct({
  ...rates,
  /** A request with more tokens of input than `over`, the ones of the cache too, is charged whole at these. */
  tiers: Schema.optionalKey(Schema.Array(Schema.Struct({ over: Positive, ...rates }))),
  /** The tokens that fit in the model, by the catalogue. */
  window: Schema.optionalKey(Positive),
  /** Of a correction of the catalogue: the page that says it, the day that it was read, and what the catalogue has wrong. */
  source: Schema.optionalKey(Text),
  read: Schema.optionalKey(Day),
  why: Schema.optionalKey(Text)
})
export type ModelPrice = typeof ModelPrice.Type

export const RunsOn = Schema.Literals(["local", "server"])
export type RunsOn = typeof RunsOn.Type

export const Provider = Schema.Struct({
  id: ProviderId,
  reached_by: Schema.Struct({ adapter: Schema.Literals(["pi-ai", "dsh"]), provider: Text }),
  sign_in: Schema.Literals(["browser", "key"]),
  paid: Schema.Literals(["plan", "use"]),
  /** `null` is no limit. */
  active_accounts: Schema.NullOr(Positive),
  consent: Schema.Array(Consent),
  /** `null`: nothing to renew. */
  renew_minutes: Schema.NullOr(Positive),
  left: Schema.NullOr(LeftReader),
  left_why: Schema.optionalKey(Text),
  spent: Schema.Struct({
    /** The ones that dsh does not know by itself. `null`: nobody looked them up. */
    codes: Schema.NullOr(Schema.Array(Text)),
    back_at: Text,
    ask_again_minutes: Positive
  }),
  app_cap: Schema.optionalKey(Text),
  runs_on: Schema.NonEmptyArray(RunsOn),
  credential: Schema.Literals(["sign-in", "key"]),
  /** False: mstack has no search of the web with it. `usd`: what the provider charges for each one, besides its tokens. */
  search: Schema.Union([Schema.Literal(false), Schema.Struct({ usd: Amount })]),
  /** As a part of the price of input. `null`: not known. */
  cache: Schema.Struct({
    read: Price,
    write: Price,
    minutes: Schema.optionalKey(Positive),
    write_long: Schema.optionalKey(Price),
    minutes_long: Schema.optionalKey(Positive)
  }),
  /** In the file, only what the catalogue has wrong or does not have. Whoever reads the providers gets all of them: `src/core/accounts/prices.ts`. */
  prices: Schema.NullOr(Schema.Record(Schema.String, ModelPrice)),
  /** The model with which a general CTO starts when nobody wrote its row. Without it, the first one that has a price. */
  starts_with: Schema.optionalKey(Text),
  source: Schema.Record(Schema.String, Text),
  read: Day,
  tried: Schema.NullOr(Text)
})
export type Provider = typeof Provider.Type

export const Providers = Schema.Struct({ format: Format, providers: Schema.Array(Provider) })
export type Providers = typeof Providers.Type
