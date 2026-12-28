import { Effect, Layer } from "effect"
import { afterTurn, newState } from "../../../core/accounts/index.ts"
import { busyOf } from "../../../core/admission/fits.ts"
import { readLine } from "../../../core/admission/line.ts"
import { AccountId } from "../../../core/schema/ids.ts"
import type { Provider } from "../../../core/schema/machine/index.ts"
import { Accounts } from "../../../core/services/accounts.ts"
import { MachineStore } from "../../../core/services/store.ts"

/** One account in each pool, with its name. What a turn says of it is written as the real one does. */
export const accountsWith = (cache: Provider["cache"] = { read: null, write: null }) => Layer.effect(Accounts, Effect.gen(function*() {
  const machine = yield* MachineStore
  const no = () => Effect.die(new Error("nobody asks for this of the accounts here"))
  return Accounts.of({
    file: no(),
    change: no,
    providers: no(),
    provider: no,
    ofPool: (_project, pool) => Effect.succeed({ id: AccountId.make(pool) } as never),
    now: () => Effect.succeed({ provider: { cache } } as never),
    opened: no,
    readLeft: no,
    turnEnded: (account, end) =>
      machine.transaction((tx) =>
        Effect.gen(function*() {
          const row = (yield* tx.row("account_state", { account })) ?? newState(account)
          yield* tx.put("account_state", afterTurn(row, end, tx.at, 30, busyOf(yield* readLine(tx, Date.parse(tx.at)), account)))
        }))
  })
}))
export const layerAccounts = accountsWith()
