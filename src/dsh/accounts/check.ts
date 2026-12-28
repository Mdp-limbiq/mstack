import { Effect } from "effect"
import { isKey, keepMonth } from "../../core/accounts/monthly.ts"
import { Refused } from "../../core/schema/errors.ts"
import type { AccountId } from "../../core/schema/ids.ts"
import { Accounts } from "../../core/services/accounts.ts"
import { signsInAgain } from "./store.ts"
import { tryAccount } from "./try.ts"

/** One short request, and what it said of the account is kept for every project. */
export const checkAccount = Effect.fnUntraced(function*(id: AccountId) {
  const accounts = yield* Accounts
  const { account, provider } = yield* accounts.now(id)
  if (isKey(account)) {
    // Its provider would answer, and the owner said that nothing more is spent
    const { isReached, most, spent, until } = yield* keepMonth(account)
    if (isReached) {
      return yield* new Refused({
        rule: "account-spent",
        says: `${id} spent USD ${spent.toFixed(2)} of the ${most} of its month`,
        satisfy: `It comes back at ${until}, or when the owner raises it: \`mstack account limit ${id} <usd>\``
      })
    }
  }
  const answer = yield* tryAccount(account, provider)
  switch (answer._tag) {
    case "Open":
      yield* accounts.opened(id)
      return { account: id, state: "open", until: null, says: `it answered with ${answer.model}` } as const
    case "Spent": {
      yield* accounts.turnEnded(id, { _tag: "Spent", code: answer.code, resets_at: null })
      const { state: { next_try_at } } = yield* accounts.now(id)
      return yield* new Refused({
        rule: "account-spent",
        says: `${id} has nothing left: ${answer.says}`,
        satisfy: `It comes back ${provider.spent.back_at === "unknown" ? "when its provider says" : provider.spent.back_at}.${next_try_at === null ? "" : ` mstack asks it again at ${next_try_at}.`}`
      })
    }
    case "SignedOut":
      return yield* new Refused({
        rule: "not-signed-in",
        says: `${id} is not signed in: ${answer.says}`,
        satisfy: signsInAgain(account)
      })
    case "Unknown":
      return { account: id, state: "unknown", until: null, says: answer.says } as const
  }
})
