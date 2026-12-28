import { Effect } from "effect"
import { randomUUID } from "node:crypto"
import type { Call } from "../program/contract.ts"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Uuid } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import { holdAccounts } from "./file.ts"
import { recordLimit } from "./finish-limit.ts"
import type { LimitPlan } from "./finish-limit.ts"
import { finishAllUses } from "./finish-use.ts"
import { keepMonth, keyNamed, withMonthly } from "./monthly.ts"
import { storeOf } from "./project-parts.ts"

// The owner says how much a key may spend. No code of the supervisor imports this file.

export interface LimitSet {
  readonly account: AccountId
  readonly before: number
  readonly now: number
}

export const setLimit = (account: AccountId, usd: number, words: string | undefined, call: Call) =>
  Effect.scoped(Effect.gen(function*() {
    const project = yield* (yield* Place).project
    const store = yield* storeOf(project)
    return yield* holdAccounts((file) =>
      Effect.gen(function*() {
        const { accounts } = yield* finishAllUses(file, [project])
        const key = yield* keyNamed(accounts.accounts, account)
        const changed: LimitSet = { account, before: key.monthly_usd, now: usd }
        const kept = call.kept?.(changed)
        if (key.monthly_usd === usd) {
          yield* keepMonth(key)
          if (kept !== undefined) yield* store.transaction((tx) => tx.keepCall(kept))
          return changed
        }
        const plan: LimitPlan = { limit_of: account, before: key.monthly_usd, now: usd, words: words === undefined || words.trim() === "" ? null : words.trim() }
        const id = Uuid.make(randomUUID())
        const at = yield* store.transaction((tx) => Effect.as(tx.intend({ id, kind: "account", subject: account, data: plan }), tx.at))
        yield* file.write(withMonthly(accounts, account, usd)).pipe(
          Effect.tapError(() => Effect.ignore(store.transaction((tx) => tx.settle(id))))
        )
        yield* keepMonth({ ...key, monthly_usd: usd })
        yield* recordLimit(project, store, { id, at }, plan, { kept }).pipe(
          Effect.catchIf((error) => error._tag !== "AlreadyKept", ({ message }) =>
            new Unavailable({
              needs: `the records of ${project.name}`,
              says: `the limit of ${account} is changed, and its record is not written: ${message}. The supervisor finishes it, and this can be repeated`
            }))
        )
        return changed
      }))
  }))
