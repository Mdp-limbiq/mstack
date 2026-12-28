import { Effect, Layer } from "effect"
import { importModule } from "../../../modules.ts"
import { ownerText } from "../../../owner-text/index.ts"
import type { Place } from "../../program/place.ts"
import { Unavailable } from "../../schema/errors.ts"
import type { Admission } from "../../services/admission.ts"
import type { Duties } from "../../services/duties.ts"
import type { Guidance } from "../../services/guidance.ts"
import type { OwnerText } from "../../services/owner-text.ts"
import type { Files, Git, Locks, Processes } from "../../services/platform.ts"
import { Records } from "../../services/records.ts"
import type { MachineStore, Store } from "../../services/store.ts"
import type { Checks, Tree } from "../../services/tree.ts"
import { layerWorkspaces } from "../../workspaces/index.ts"
import { layerStages } from "../index.ts"

// What the five programs of a change need, for whoever runs one with no host. Inside dsh the host gives its own.

/** What another piece of mstack gives, from the `index.ts` of its folder. Without one, whoever needs it says so. */
const piece = <Gives, Needs>(folder: string, name: string) =>
  Layer.unwrap(Effect.gen(function*() {
    const module = importModule(`core/${folder}/index`)
    const its = module === undefined ? undefined : (yield* Effect.promise(() => module)) as Readonly<Record<string, unknown>>
    const layer = its?.[name] ?? its?.["layer"]
    if (layer === undefined) {
      return yield* new Unavailable({ needs: `src/core/${folder}`, says: `this build of mstack does not have its ${name}` })
    }
    return layer as Layer.Layer<Gives, Unavailable, Needs | Place>
  }))

type System = Processes | Git | Files | Locks
type Base = System | Records | Store | MachineStore

export const layerOf = (system: Layer.Layer<System>) => {
  const kept = Layer.mergeAll(
    piece<Records, System>("records", "layerRecords"),
    piece<Store, System>("state", "layerStore"),
    piece<MachineStore, System>("state", "layerMachineStore")
  ).pipe(Layer.provideMerge(system))
  const trees = piece<Tree, Base>("tree", "layerTree").pipe(Layer.provideMerge(kept))
  // The checks write through the stages and wait for a place of the computer, so both come before them
  const moving = Layer.mergeAll(layerStages, piece<Admission, Base>("admission", "layerAdmission")).pipe(Layer.provideMerge(trees))
  const checked = piece<Checks, Layer.Success<typeof moving>>("tree", "layerChecks").pipe(Layer.provideMerge(moving))
  return layerWorkspaces.pipe(Layer.provideMerge(checked))
}
type All = Layer.Success<ReturnType<typeof layerOf>>

/** For `direct`, that gives a duty again. */
export const layerDuties = piece<Duties, All>("duties", "layerDuties")

/** The owner's language is of the project, and is known when its records are. */
const texts = Layer.unwrap(Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return ownerText(value.header.owner_language)
}))
/** For `review`, that asks for the questions of its prompt. */
export const layerGuidance = piece<Guidance, All | Duties | OwnerText>("guidance", "layerGuidance").pipe(
  Layer.provide(Layer.mergeAll(layerDuties, texts))
)
