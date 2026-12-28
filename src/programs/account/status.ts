import { Effect, Layer, Stream } from "effect"
import { accountStatus as status } from "../../core/accounts/status.ts"
import { program } from "../../core/program/contract.ts"
import { accountStatus } from "../../core/program/contracts/account/status.ts"
import { layerMachineStore, layerStores } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { statusTable } from "./status-table.ts"

export default program(accountStatus, {
  only: {
    run: ({ account, all = false, fresh = false, provider }) =>
      // A role runs it inside of dsh, that has only the store of its own project
      Stream.fromIterableEffect(Effect.provide(status({ account, all, fresh, provider }), layerStores)),
    printAll: (lines) => statusTable(lines, Date.now(), Intl.DateTimeFormat().resolvedOptions().timeZone)
  }
}, Layer.provideMerge(layerMachineStore, layerSystem))
