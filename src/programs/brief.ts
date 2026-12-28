import { Effect, Layer } from "effect"
import { expectedOf, layerGuidance } from "../core/guidance/index.ts"
import { brief } from "../core/program/contracts/brief.ts"
import { program } from "../core/program/contract.ts"
import type { ProgramError } from "../core/program/contract.ts"
import { Place } from "../core/program/place.ts"
import { roleOf } from "../core/schema/address.ts"
import { Refused, Unavailable } from "../core/schema/errors.ts"
import type { Admission } from "../core/services/admission.ts"
import type { Duties } from "../core/services/duties.ts"
import { Guidance } from "../core/services/guidance.ts"
import type { Brief } from "../core/services/guidance.ts"
import type { Files, Git, Locks, Platform, Processes } from "../core/services/platform.ts"
import { Records } from "../core/services/records.ts"
import type { Stages } from "../core/services/stages.ts"
import type { MachineStore, Store } from "../core/services/store.ts"
import type { Tree } from "../core/services/tree.ts"
import type { Workspaces } from "../core/services/workspaces.ts"
import { importModule } from "../modules.ts"
import { layerAsk } from "../notifier/ask.ts"
import { briefOfSeveral } from "../notifier/portfolio.ts"
import { ownerText } from "../owner-text/index.ts"
import { layerPlatform, layerSystem } from "../platform/layer.ts"

/** Each layer of another piece: its module in `src`, and the name that it has there. */
export const pieces = {
  store: ["core/state/index", "layerStore"],
  machine: ["core/state/index", "layerMachineStore"],
  records: ["core/records/index", "layerRecords"],
  tree: ["core/tree/index", "layerTree"],
  stages: ["core/stages/index", "layerStages"],
  workspaces: ["core/workspaces/index", "layerWorkspaces"],
  admission: ["core/admission/index", "layerAdmission"],
  duties: ["core/duties/index", "layerDuties"]
} as const

type System = Files | Git | Processes | Locks | Place

const piece = <Gives, Needs>(name: keyof typeof pieces): Layer.Layer<Gives, ProgramError, Needs> =>
  Layer.unwrap(Effect.gen(function*() {
    const [path, its] = pieces[name]
    const module = importModule(path)
    if (module === undefined) {
      return yield* new Unavailable({ needs: `src/${path}.ts`, says: "this build of mstack does not have it" })
    }
    const layer = ((yield* Effect.promise(() => module)) as Readonly<Record<string, unknown>>)[its]
    if (layer === undefined) return yield* new Unavailable({ needs: `src/${path}.ts`, says: `it gives no \`${its}\`` })
    return layer as Layer.Layer<Gives, ProgramError, Needs>
  }))

const kept = Layer.mergeAll(
  piece<Store, System>("store"),
  piece<MachineStore, System>("machine"),
  piece<Records, System>("records"),
  layerPlatform
).pipe(Layer.provideMerge(layerSystem))

/** The owner's language is of the project, and is known when its records are. */
const texts = Layer.unwrap(Effect.gen(function*() {
  const { value } = yield* (yield* Records).get("project")
  return ownerText(value.header.owner_language)
}))

type Kept = System | Store | MachineStore | Records | Platform

/** The order in which they need each other. */
const ofOne = layerGuidance.pipe(
  Layer.provide(Layer.merge(piece<Duties, Kept | Stages | Tree | Admission>("duties"), texts)),
  Layer.provide(Layer.merge(piece<Stages, Kept | Tree>("stages"), piece<Admission, Kept>("admission"))),
  Layer.provide(Layer.merge(piece<Tree, Kept>("tree"), piece<Workspaces, Kept>("workspaces"))),
  Layer.provideMerge(kept)
)

/**
 * A chat with several projects has no store of a project here: each one is asked where it is. Only what is of this
 * computer is there.
 */
const layer = Layer.unwrap(Effect.gen(function*() {
  const place = yield* Place
  const ofSeveral = piece<MachineStore, System>("machine").pipe(Layer.provideMerge(layerSystem)) as unknown as typeof ofOne
  return yield* place.project.pipe(
    Effect.as(ofOne),
    Effect.catchTag("Misused", (error) =>
      Effect.flatMap(place.controller, (folder) => folder !== undefined && folder.projects.length > 1 ? Effect.succeed(ofSeveral) : Effect.fail(error)))
  )
}))

const notRegistered = (what: string) =>
  new Refused({
    rule: "not-the-controller",
    says: `this chat is not the registered one of ${what}, so it does not get that part`,
    satisfy: "The owner may move it here with `mstack controller here`"
  })

/** The projects of this chat, when it has several and none was named. */
const severalHere = Effect.gen(function*() {
  const place = yield* Place
  const isNamed = yield* place.project.pipe(Effect.as(true), Effect.catchTag("Misused", () => Effect.succeed(false)))
  const folder = isNamed ? undefined : yield* place.controller
  return folder === undefined || folder.projects.length < 2 ? undefined : folder
})

const printed = ({ lines, text }: Brief, sources: boolean | undefined): string =>
  sources === true ? lines.map(({ source, text: line }) => (source === "" ? line : `[${source}] ${line}`)).join("\n") : text

export default program(brief, {
  only: {
    run: Effect.fnUntraced(function*({ address, sources }, { caller }) {
      const role = roleOf(address)
      const several = role === "controller" ? yield* severalHere : undefined
      if (role === "controller" && caller._tag === "Chat") {
        return yield* notRegistered(several === undefined ? "the project" : "these projects")
      }
      if (several !== undefined) {
        return printed(yield* briefOfSeveral(several, caller._tag === "Controller" ? caller.tool : several.chat?.tool), sources)
      }
      // A role of the team is of one project, so with several and none named this says to name it
      yield* (yield* Place).project
      const { value } = yield* (yield* Records).get("project")
      const built = yield* (yield* Guidance).brief(
        address,
        expectedOf(value.header, role),
        caller._tag === "Controller" ? { tool: caller.tool } : undefined
      )
      return printed(built, sources)
    })
  }
}, Layer.merge(layer, layerAsk))
