import { Effect, Layer } from "effect"
import { layer as layerBus } from "../../bus/index.ts"
import type { ProgramError } from "../../core/program/contract.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import type { Accounts } from "../../core/services/accounts.ts"
import type { Admission } from "../../core/services/admission.ts"
import type { Duties } from "../../core/services/duties.ts"
import type { Guidance } from "../../core/services/guidance.ts"
import type { OwnerText } from "../../core/services/owner-text.ts"
import { Records } from "../../core/services/records.ts"
import type { Stages } from "../../core/services/stages.ts"
import type { MachineStore, Store } from "../../core/services/store.ts"
import type { Checks, Tree } from "../../core/services/tree.ts"
import type { Workspaces } from "../../core/services/workspaces.ts"
import { importModule } from "../../modules.ts"
import layerCallLog from "../../core/state/call-log.ts"
import { layerPlatform } from "../../platform/layer.ts"
import { layerCredentials } from "../accounts/store.ts"
import { ownerText } from "../../owner-text/index.ts"
import type { Ground, Parts } from "./host.ts"

// The services of the other pieces, each by the name of its file: one that is not in this build is said by its name.

/** `src/core/<piece>/index.ts`, and the layer that it exports. */
export const pieces = {
  Store: ["state", "layerStore"],
  MachineStore: ["state", "layerMachineStore"],
  Records: ["records", "layerRecords"],
  Accounts: ["accounts", "layerAccounts"],
  Admission: ["admission", "layerAdmission"],
  Tree: ["tree", "layerTree"],
  Stages: ["stages", "layerStages"],
  Checks: ["tree", "layerChecks"],
  Workspaces: ["workspaces", "layerWorkspaces"],
  Duties: ["duties", "layerDuties"],
  Guidance: ["guidance", "layerGuidance"]
} as const

const find = Effect.fnUntraced(function*(piece: string, name: string) {
  const module = importModule(`core/${piece}/index`)
  return module === undefined ? undefined : ((yield* Effect.promise(() => module)) as Readonly<Record<string, unknown>>)[name]
})

/** Layers that take the place of the ones of the build. */
export type Given = Partial<Record<keyof typeof pieces, Layer.Layer<never, ProgramError, Ground | Parts | OwnerText>>>

/** The owner's language is of the project, and is known when its records are. */
const texts = Layer.unwrap(Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return ownerText(value.header.owner_language)
}))

export const layerProductWith = (given: Given) => {
  const piece = <Gives>(its: keyof typeof pieces) =>
    Layer.unwrap(Effect.gen(function*() {
      const [folder, name] = pieces[its]
      const layer = given[its] ?? (yield* find(folder, name))
      if (layer === undefined) return yield* new Unavailable({ needs: `\`${name}\` of src/core/${folder}/index.ts`, says: "this build of mstack does not have it" })
      // Each asks for some of what is under it, and nobody outside knows which
      return layer as Layer.Layer<Gives, ProgramError, Ground | Parts>
    }))

  return piece<Guidance>("Guidance").pipe(
    Layer.provide(texts),
    Layer.provideMerge(Layer.mergeAll(piece<Workspaces>("Workspaces"), piece<Duties>("Duties"), layerBus)),
    Layer.provideMerge(piece<Checks>("Checks")),
    Layer.provideMerge(piece<Stages>("Stages")),
    Layer.provideMerge(piece<Tree>("Tree")),
    Layer.provideMerge(Layer.merge(piece<Admission>("Admission"), piece<Accounts>("Accounts").pipe(Layer.provideMerge(layerCredentials)))),
    Layer.provideMerge(piece<Records>("Records")),
    // The tools leave the time of each call there: 17-telemetry.md
    Layer.provideMerge(Layer.mergeAll(piece<Store>("Store"), piece<MachineStore>("MachineStore"), layerCallLog)),
    // A tool has no layer of its own, and some write an hour in the zone of the computer
    Layer.provideMerge(layerPlatform)
  ) as Layer.Layer<Parts, ProgramError, Ground>
}

export const layerProduct = layerProductWith({})
