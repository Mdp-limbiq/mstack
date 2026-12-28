import { Effect, Layer } from "effect"
import { layerAccounts } from "../../core/accounts/index.ts"
import { layerRecords } from "../../core/records/index.ts"
import { Records } from "../../core/services/records.ts"
import { layerMachineStore } from "../../core/state/index.ts"
import { ownerText } from "../../owner-text/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { layerCredentials } from "./store.ts"
import { layerTerminal } from "./terminal.ts"

// What the programs of `account` need in a shell. None of them needs dsh.

/** An account is opened also where there is no project yet, and then nothing says the language of its owner. */
const texts = Layer.unwrap(
  Effect.flatMap(Records, (records) => records.get("project")).pipe(
    Effect.map(({ value }) => value.header.owner_language),
    Effect.provide(layerRecords),
    Effect.catch(() => Effect.succeed("es")),
    Effect.map(ownerText)
  )
)

const credentials = layerCredentials.pipe(Layer.provideMerge(layerMachineStore))

export const layerOfAccounts = layerAccounts.pipe(Layer.provideMerge(credentials), Layer.provideMerge(layerSystem))

export const layerOfOwner = Layer.mergeAll(layerOfAccounts, layerTerminal.pipe(Layer.provide(layerSystem)), texts.pipe(Layer.provide(layerSystem)))
