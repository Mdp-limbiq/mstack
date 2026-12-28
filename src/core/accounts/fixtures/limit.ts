import { Effect } from "effect"
import type { AccountId } from "../../schema/ids.ts"
import { changeAccounts } from "../file.ts"
import { keepMonth, keyNamed, withMonthly } from "../monthly.ts"

/** The owner changed the limit of a key, in another project or with their own hands: the file and the month, and no record. */
export const setMonthly = Effect.fnUntraced(function*(id: AccountId, monthly_usd: number) {
  const key = yield* changeAccounts(({ accounts }) =>
    Effect.map(keyNamed(accounts.accounts, id), (old) => [withMonthly(accounts, id, monthly_usd), { ...old, monthly_usd }] as const))
  yield* keepMonth(key)
})
