import { Effect, Layer } from "effect"
import { placeOf, recordsOf } from "../../records/fixtures/world.ts"
import { layerSystem } from "../../../platform/layer.ts"
import { Address } from "../../schema/address.ts"
import { DatedId, Uuid } from "../../schema/ids.ts"
import { layerStore } from "../../state/index.ts"
import { decideArchitecture } from "../decide.ts"

// A process that decides an architecture in the project of a world: decides-one.ts <project> <address> <id> <why>

const [project = "", by = "", id = "", why = "", decision] = process.argv.slice(2)
const world = { project, mstackHome: `${process.env["HOME"]}/.mstack`, env: process.env as Record<string, string> }
const address = Address.make(by)
const session = Uuid.make("00000000-0000-4000-8000-000000000009")

await Effect.runPromise(
  decideArchitecture({ slug: DatedId.make(id), why, ...(decision ? { decision: DatedId.make(decision) } : {}) }, { address, session, change: undefined }, {
    caller: { _tag: "Role", role: "line-cto", address, session },
    requestId: session
  }).pipe(
    Effect.scoped,
    Effect.provide(Layer.mergeAll(recordsOf(world), layerStore.pipe(Layer.provide(placeOf(world))))),
    Effect.provide(layerSystem)
  )
)
