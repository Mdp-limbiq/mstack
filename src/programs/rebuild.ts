import { Layer, Stream } from "effect"
import { rebuild as contract } from "../core/program/contracts/rebuild.ts"
import { program } from "../core/program/contract.ts"
import { layerRecords } from "../core/records/index.ts"
import { layerStores } from "../core/state/index.ts"
import { layerSystem } from "../platform/layer.ts"
import { rebuild } from "./rebuild/rebuild.ts"

export default program(contract, {
  only: {
    run: () => Stream.fromIterableEffect(rebuild),
    print: ({ count, says, what }) => `${what}: ${count}. ${says}`
  }
}, Layer.merge(layerRecords, layerStores).pipe(Layer.provideMerge(layerSystem)))
