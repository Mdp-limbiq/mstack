import { Context, Effect, Layer } from "effect"
import type { ProgramError } from "../../core/program/contract.ts"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { OwnerText } from "../../core/services/owner-text.ts"
import { Duties } from "../../core/services/duties.ts"
import type { Admission } from "../../core/services/admission.ts"
import type { Files, Git, Locks, Platform, Processes } from "../../core/services/platform.ts"
import { Records } from "../../core/services/records.ts"
import type { Stages } from "../../core/services/stages.ts"
import type { MachineStore, Store } from "../../core/services/store.ts"
import type { Tree } from "../../core/services/tree.ts"
import { importModule } from "../../modules.ts"
import { ownerText } from "../../owner-text/index.ts"
import { layerPlatform, layerSystem } from "../../platform/layer.ts"

// What the programs of the owner's side need, in a shell.

type System = Processes | Git | Files | Locks | Place

/** A layer of another piece, by its file and its name. Without that piece the program says so, and ends with 3. */
export const layerOf = <A, R>(path: string, name: string): Layer.Layer<A, ProgramError, R> =>
  Layer.unwrap(Effect.gen(function*() {
    const module = importModule(path)
    if (module === undefined) return yield* new Unavailable({ needs: `src/${path}.ts`, says: "this build of mstack does not have it" })
    const layer = ((yield* Effect.promise(() => module)) as Readonly<Record<string, unknown>>)[name]
    if (layer === undefined) {
      return yield* new Unavailable({
        needs: `\`${name}\` of src/${path}.ts`,
        says: "the file is in this build of mstack, and has nothing with that name"
      })
    }
    return layer as Layer.Layer<A, ProgramError, R>
  }))

/** The file and the name of each one. The compiler does not see them, so `layer.test.ts` looks for each. */
export const pieces = {
  store: ["core/state/index", "layerStore"],
  machine: ["core/state/index", "layerMachineStore"],
  records: ["core/records/index", "layerRecords"],
  tree: ["core/tree/index", "layerTree"],
  stages: ["core/stages/index", "layerStages"],
  admission: ["core/admission/index", "layerAdmission"],
  duties: ["core/duties/index", "layerDuties"]
} as const

const machine = layerOf<MachineStore, System>(...pieces.machine)
const stores = Layer.merge(layerOf<Store, System>(...pieces.store), machine)
const records = layerOf<Records, System>(...pieces.records)
const tree = layerOf<Tree, System | Records | Store | Platform>(...pieces.tree)
const stages = layerOf<Stages, System | Records | Store | Tree>(...pieces.stages)

/** Whether a duty that passed up still holds. It is asked almost never, and what it needs is built only then. */
const duties = Layer.unwrap(Effect.sync(() => {
  if (importModule(pieces.duties[0]) === undefined) return Layer.empty as Layer.Layer<Duties>
  const its = layerOf<Duties, System | Records | Store | MachineStore | Stages | Tree | Platform | Admission>(...pieces.duties).pipe(
    Layer.provide(Layer.merge(stages, layerOf<Admission, System | Records | Store | MachineStore>(...pieces.admission))),
    Layer.provide(tree)
  )
  return Layer.effect(Duties, Effect.gen(function*() {
    const scope = yield* Effect.scope
    const around = yield* Effect.context<System | Records | Store | MachineStore | Platform>()
    const built = yield* Effect.cached(
      Layer.buildWithScope(its, scope).pipe(
        Effect.provideContext(around),
        Effect.map((context) => Context.get(context, Duties)),
        Effect.mapError((error) => new Unavailable({ needs: "the duties of the team", says: error.message }))
      )
    )
    return Duties.of({
      now: Effect.flatMap(built, (one) => one.now),
      holds: (duty) => Effect.flatMap(built, (one) => one.holds(duty)),
      message: (duty) => Effect.flatMap(built, (one) => one.message(duty))
    })
  }))
}))

/** In the language of the project. */
const texts = Layer.unwrap(Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return ownerText(value.header.owner_language)
}))

export const ownerSide: Layer.Layer<Store | MachineStore | Records | OwnerText | Platform, ProgramError, Place> = Layer.mergeAll(
  stores,
  texts.pipe(Layer.provideMerge(records)),
  layerPlatform
).pipe(Layer.provide(layerSystem))

type OwnerSide = Layer.Success<typeof ownerSide>

/**
 * For what a chat with several projects reads at once, and for a project of a server: then there is no project here whose
 * store could be opened, and each one is asked by itself. Only the store of this computer is there, and the program looks
 * at the place before it asks for anything else.
 */
export const ownerSideHere = Layer.unwrap(Effect.gen(function*() {
  const place = yield* Place
  const elsewhere = Layer.provide(machine, layerSystem) as Layer.Layer<OwnerSide, ProgramError, Place>
  return yield* place.project.pipe(
    Effect.map(({ host }) => (host === null ? Layer.merge(ownerSide, Layer.provide(duties, Layer.provideMerge(ownerSide, layerSystem))) : elsewhere)),
    Effect.catchTag("Misused", (error) =>
      Effect.flatMap(place.controller, (folder) => (folder !== undefined && folder.projects.length > 1 ? Effect.succeed(elsewhere) : Effect.fail(error))))
  )
}))

/** What the team says to the owner is already in their language. */
export const teamSide: Layer.Layer<Store | MachineStore | Records | Files | Git | Locks | Processes, ProgramError, Place> = Layer.merge(stores, records).pipe(
  Layer.provideMerge(layerSystem)
)

/** `status` reads the stage of each change, and says nothing to the owner. */
export const withStages: Layer.Layer<Store | MachineStore | Records | Stages | Platform, ProgramError, Place> = stages.pipe(
  Layer.provide(tree),
  Layer.provideMerge(Layer.mergeAll(stores, records, layerPlatform)),
  Layer.provide(layerSystem)
)
