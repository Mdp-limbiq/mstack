import type { Api, Model } from "@earendil-works/pi-ai"
import { Effect, Redacted } from "effect"
import { costOfRequest, isKey, keepMonth } from "../../core/accounts/monthly.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import type { Account, ModelPrice, Provider } from "../../core/schema/machine/index.ts"
import { Credentials } from "../../core/services/accounts.ts"
import type { AccountsError } from "../../core/services/accounts.ts"
import type { MachineStore } from "../../core/services/store.ts"
import { bearerOf, loadLibrary, reach, renewOf } from "./pi.ts"
import { spentCode } from "./spent.ts"

/** What an account answered to one short request. */
export type Answer =
  | { readonly _tag: "Open"; readonly model: string }
  | { readonly _tag: "Spent"; readonly code: string | null; readonly says: string }
  | { readonly _tag: "SignedOut"; readonly says: string }
  | { readonly _tag: "Unknown"; readonly says: string }

interface Priced {
  readonly model: Model<Api>
  readonly price: ModelPrice
}

/** With a limit, only the ones that have a price: what the others cost could not be counted. */
const priced = (models: ReadonlyArray<Model<Api>>, { prices }: Provider, isCounted: boolean): ReadonlyArray<Priced> =>
  models.flatMap((model) => {
    const price = isCounted ? prices?.[model.id] : { input: model.cost.input, output: model.cost.output }
    return price === undefined ? [] : [{ model, price }]
  })

/** The ones that cost something, from the one that costs least. */
const fromCheapest = (all: ReadonlyArray<Priced>) =>
  all.filter(({ price }) => price.input > 0).toSorted((a, b) => a.price.input + a.price.output - b.price.input - b.price.output)

/** The catalogue has models that a provider closed to new accounts, and that says nothing of the account. */
const mostModels = 4

const firstLine = (text: string, hide: string) => (text.split("\n")[0] ?? "").replaceAll(hide, "***").slice(0, 300)

/**
 * One request of a few tokens. The model is the one that costs least, unless the caller knows one that the account serves. When
 * it does not serve the model, the next one is asked.
 */
export const tryAccount = Effect.fnUntraced(function*(account: Account, provider: Provider, model?: string): Effect.fn.Return<Answer, AccountsError, Credentials | MachineStore> {
  const { createModels } = yield* loadLibrary("models")
  const one = yield* reach(provider)
  const all = priced(one.getModels(), provider, isKey(account))
  const candidates = [...new Set([...all.filter((one) => one.model.id === model), ...fromCheapest(all)])].slice(0, mostModels)
  if (candidates.length === 0) {
    return yield* new Unavailable({
      needs: provider.id,
      says: isKey(account) ? `there is no price for a model that it serves, so the monthly limit of ${account.id} could not be held` : "it has no model to try"
    })
  }
  const credentials = yield* Credentials
  const credential = yield* credentials.current(account, renewOf(provider))
  const apiKey = Redacted.value(bearerOf(provider, credential))
  const models = createModels()
  models.setProvider(one)
  let unserved = ""
  for (const { model: chosen, price } of candidates) {
    let status = 0
    const answer = yield* Effect.tryPromise({
      try: (signal) =>
        models.completeSimple(chosen, { messages: [{ role: "user", content: "Answer with one word: ready?", timestamp: 0 }] }, {
          apiKey,
          maxTokens: 16,
          maxRetries: 0,
          signal: AbortSignal.any([signal, AbortSignal.timeout(60_000)]),
          onResponse: (response) => void (status = response.status)
        }),
      catch: (error) => new Unavailable({ needs: provider.id, says: firstLine(String(error), apiKey) })
    })
    if (isKey(account)) {
      const { cacheRead, cacheWrite, input, output } = answer.usage
      yield* keepMonth(account, { usd: costOfRequest({ in: input, cached: cacheRead, written: cacheWrite, out: output }, price) })
    }
    if (answer.stopReason !== "error" && answer.stopReason !== "aborted") return { _tag: "Open", model: chosen.id }
    const message = answer.errorMessage ?? "it gave no reason"
    const says = firstLine(message, apiKey)
    const code = spentCode(provider, message)
    if (code !== undefined) return { _tag: "Spent", code, says }
    if (status === 401 || /\b401\b/.test(message)) {
      yield* credentials.refused(account, credential)
      return { _tag: "SignedOut", says }
    }
    // It answered, and only asks for fewer at once
    if (status === 429 || /\b429\b/.test(message)) return { _tag: "Open", model: chosen.id }
    if (status !== 404 && !/\b404\b/.test(message)) return { _tag: "Unknown", says }
    unserved = says
  }
  return { _tag: "Unknown", says: unserved }
})
