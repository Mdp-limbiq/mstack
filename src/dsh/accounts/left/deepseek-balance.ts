import { Effect, Redacted, Schema } from "effect"
import type { LeftReader } from "../../../core/accounts/left.ts"
import { Unavailable } from "../../../core/schema/errors.ts"
import { Credentials } from "../../../core/services/accounts.ts"
import { bearerOf, renewOf } from "../pi.ts"

// The balance of a key of DeepSeek, asked with the same key that the roles use.

const address = "https://api.deepseek.com/user/balance"
const patience = 15_000

/** It writes each amount as a text. */
const Balance = Schema.fromJsonString(Schema.Struct({
  balance_infos: Schema.Array(Schema.Struct({ currency: Schema.String, total_balance: Schema.FiniteFromString }))
}))

const failed = (says: string) => new Unavailable({ needs: "the balance of the key", says })

const read: LeftReader = (account, provider) =>
  Effect.gen(function*() {
    const credential = yield* (yield* Credentials).current(account, renewOf(provider)).pipe(
      Effect.catchTags({ Refused: ({ says }) => failed(says), FileFailed: () => failed("its key cannot be read") })
    )
    const { status, text } = yield* Effect.tryPromise({
      try: async (signal) => {
        const answer = await fetch(address, {
          headers: { accept: "application/json", authorization: `Bearer ${Redacted.value(bearerOf(provider, credential))}` },
          signal: AbortSignal.any([signal, AbortSignal.timeout(patience)])
        })
        return { status: answer.status, text: await answer.text() }
      },
      // What the network said may have what was sent
      catch: () => failed("its provider did not answer")
    })
    if (status !== 200) return yield* failed(status === 401 ? "its provider does not take the key" : `its provider answered with ${status}`)
    const { balance_infos } = yield* Schema.decodeUnknownEffect(Balance)(text).pipe(
      Effect.mapError(() => failed("the answer of its provider is not the one that was read"))
    )
    if (balance_infos.length === 0) return yield* failed("its provider gave no amount")
    return balance_infos.map(({ currency, total_balance }, at) => ({
      window: at === 0 ? "balance" : `balance ${currency}`,
      minutes: null,
      used_percent: null,
      amount: total_balance,
      currency,
      resets_at: null
    }))
  })

export default read
