import { Clock, Effect } from "effect"
import type { AccountId } from "../../core/schema/ids.ts"
import { Records } from "../../core/services/records.ts"
import { MachineStore } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { accountOf } from "./account.ts"
import { tellOwner } from "../../core/duties/state/tell-owner.ts"
import { hourOfOwner, textsForOwner } from "./owner.ts"

/** Asked once in each stop, when it begins. It asks nothing of the owner, so its kind does not wake their chat. */
export const tellSpent = Effect.fnUntraced(function*(account: AccountId) {
  const { logger } = yield* Dsh
  yield* Effect.gen(function*() {
    const { roles } = (yield* (yield* Records).get("project")).value.header
    const texts = yield* textsForOwner
    const its = yield* Effect.filter(Object.entries(roles), ([, { pool }]) => Effect.map(accountOf(pool), (one) => one === account))
    const names = [...new Set(its.map(([key]) => texts.roles[key.split("/")[0] as keyof typeof texts.roles]))]
    const row = yield* (yield* MachineStore).row("account_state", { account })
    const until = row?.resets_at == null ? undefined : hourOfOwner(row.resets_at)
    yield* tellOwner({ kind: "notice", name: `quota-${account}`, since: yield* Clock.currentTimeMillis, ...texts.accountSpent({ account, roles: names, until }) })
    // What waits for the account waits all the same when the owner cannot be told
  }).pipe(Effect.catch((error) => Effect.sync(() => logger.error(`the owner was not told that ${account} is spent: ${error.message}`))))
})
