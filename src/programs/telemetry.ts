import { Effect, Layer, Stream } from "effect"
import type { Schema } from "effect"
import { program } from "../core/program/contract.ts"
import { telemetry } from "../core/program/contracts/telemetry.ts"
import { layerMachineStore, layerStore } from "../core/state/index.ts"
import { digest } from "../core/telemetry/index.ts"
import { layerSystem } from "../platform/layer.ts"
import { layerRecords } from "../core/records/index.ts"

/** One JSON for each line, as `events`. */
export default program(telemetry, {
  digest: {
    run: ({ since }) => Stream.fromIterableEffect(Effect.map(digest(since), (lines) => lines as ReadonlyArray<Record<string, Schema.Json>>))
  }
}, Layer.provideMerge(Layer.mergeAll(layerStore, layerMachineStore, layerRecords), layerSystem))
