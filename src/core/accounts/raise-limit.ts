import { Effect, Schema } from "effect"
import { Place } from "../program/place.ts"
import { AccountId, Amount } from "../schema/ids.ts"
import { layerStores } from "../state/index.ts"
import { holdAccounts } from "./file.ts"
import { finishAllUses } from "./finish-use.ts"
import { keepMonth, keyNamed, withMonthly } from "./monthly.ts"

/** What the owner chose in a question about the limit of a key. */
export const Raise = Schema.Struct({
  account: AccountId,
  /** The limit when they answered. */
  before: Amount,
  monthly_usd: Amount
})

/**
 * Whoever finishes an answer that was cut does it later: with any other limit in the file, the owner said it after the
 * answer, and it stays. Who waited for the key goes on by itself.
 */
export const raiseLimit = Effect.fnUntraced(function*({ account, before, monthly_usd }: typeof Raise.Type) {
  const project = yield* (yield* Place).project
  yield* holdAccounts((file) =>
    Effect.gen(function*() {
      // An `account limit` that was cut is older, and with this amount in the file nobody could say that it was in force
      const { accounts } = yield* finishAllUses(file, [project])
      const key = yield* keyNamed(accounts.accounts, account)
      if (key.monthly_usd !== before) return yield* keepMonth(key)
      yield* file.write(withMonthly(accounts, account, monthly_usd))
      return yield* keepMonth({ ...key, monthly_usd })
    }))
  // Only this part of an answer looks at the other projects
}, Effect.provide(layerStores), Effect.scoped)
