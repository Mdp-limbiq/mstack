import { Effect, Layer } from "effect"
import { importModule } from "../../modules.ts"
import { ownerText } from "../../owner-text/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import type { ProgramError } from "../program/contract.ts"
import type { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import type { Admission } from "../services/admission.ts"
import type { OwnerText } from "../services/owner-text.ts"
import type { Files, Git, Locks, Processes } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import type { Stages } from "../services/stages.ts"
import type { MachineStore, Store } from "../services/store.ts"
import type { Checks, Tree } from "../services/tree.ts"
import type { Workspaces } from "../services/workspaces.ts"
import { layerChecks } from "./checks.ts"
import { layerTree } from "./tree.ts"

// What `check` and `merge` need in a shell. The host has its own, with the sandbox and the jobs.

type System = Processes | Git | Files | Locks | Place

/** A layer of another piece, by its file and its name. Without that piece the program says so, and ends with 3. */
const layerOf = <A, R>(path: string, name: string): Layer.Layer<A, ProgramError, R> =>
  Layer.unwrap(Effect.gen(function*() {
    const module = importModule(path)
    const its = module === undefined ? undefined : (yield* Effect.promise(() => module) as Effect.Effect<object>)
    const layer = (its as Readonly<Record<string, unknown>> | undefined)?.[name]
    if (layer === undefined) return yield* new Unavailable({ needs: `src/${path}.ts`, says: "this build of mstack does not have it" })
    return layer as Layer.Layer<A, ProgramError, R>
  }))

const stores = Layer.merge(
  layerOf<Store, System>("core/state/index", "layerStore"),
  layerOf<MachineStore, System>("core/state/index", "layerMachineStore")
)
const records = layerOf<Records, System>("core/records/index", "layerRecords")
const stages = layerOf<Stages, System | Records | Store | Tree>("core/stages/index", "layerStages")
const admission = layerOf<Admission, System | MachineStore | Records>("core/admission/index", "layerAdmission")
const workspaces = layerOf<Workspaces, System | Records | Store | Tree | Checks>("core/workspaces/index", "layerWorkspaces")

const texts = Layer.unwrap(Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return ownerText(value.header.owner_language)
}))

export const layerQueue: Layer.Layer<
  Exclude<System, Place> | Store | MachineStore | Records | Tree | Stages | Admission | Checks | Workspaces | OwnerText,
  ProgramError,
  Place
> = Layer.mergeAll(workspaces, texts).pipe(
  Layer.provideMerge(layerChecks),
  Layer.provideMerge(Layer.merge(stages, admission)),
  Layer.provideMerge(layerTree),
  Layer.provideMerge(Layer.mergeAll(stores, records)),
  Layer.provideMerge(layerSystem)
)
