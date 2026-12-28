import { Effect, Layer } from "effect"
import { setLimit } from "../../core/accounts/set-limit.ts"
import { program } from "../../core/program/contract.ts"
import { accountLimit } from "../../core/program/contracts/account/limit.ts"
import { layerRecords } from "../../core/records/index.ts"
import { layerStore, layerStores } from "../../core/state/index.ts"
import { onlyTheOwner } from "../../dsh/accounts/add.ts"
import { layerOfAccounts } from "../../dsh/accounts/layer.ts"
import { layerSystem } from "../../platform/layer.ts"

export default program(accountLimit, {
  only: {
    run: ({ account, usd, words }, call) => Effect.andThen(onlyTheOwner(call.caller, words), setLimit(account, usd, words, call)),
    print: ({ account, before, now }) =>
      before === now ? `${account}: it was USD ${now} a month already` : `${account}: USD ${before ?? "no limit"} -> ${now} a month`
  }
}, Layer.mergeAll(
  layerOfAccounts,
  layerStore.pipe(Layer.provide(layerOfAccounts)),
  layerRecords.pipe(Layer.provide(layerOfAccounts)),
  layerStores.pipe(Layer.provide(layerSystem))
))
