import { Context, Effect, Layer } from "effect"
import type { Unavailable } from "../schema/errors.ts"
import type { Place } from "../program/place.ts"
import { Duties } from "../services/duties.ts"
import { Guidance } from "../services/guidance.ts"
import { OwnerText } from "../services/owner-text.ts"
import { Files, Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { MachineStore, Store } from "../services/store.ts"
import { Workspaces } from "../services/workspaces.ts"
import { buildBrief } from "./brief.ts"
import { guidesOf, openGuide } from "./guides.ts"
import { theProject } from "./known.ts"
import { factsOfReview } from "./questions.ts"

export { partsOf, portfolioBrief } from "./brief.ts"
export { expectedOf } from "./known.ts"
export { waitLease } from "./of-controller.ts"
export { partOf } from "./of-portfolio.ts"
export type { ItsPart } from "./of-portfolio.ts"
export { ctoOfFlag } from "./of-cto.ts"

type Needs = Records | Store | MachineStore | Stages | Duties | Workspaces | OwnerText | Git | Files | Place

const make = Effect.gen(function*() {
  const context = yield* Effect.context<Needs>()
  return Guidance.of({
    brief: (address, has, asking) => buildBrief(address, has, asking).pipe(Effect.provide(context)),
    danger: (change) =>
      Effect.gen(function*() {
        const { path: repo } = yield* theProject
        const yaml = yield* (yield* Records).mstackYaml()
        return (yield* factsOfReview(repo, yaml, yield* (yield* Stages).of(change))).danger
      }).pipe(Effect.provide(context)),
    guides: (role) =>
      guidesOf(role).pipe(
        Effect.map((all) => all.map(({ id, says }) => ({ id, says }))),
        Effect.provide(context)
      ),
    guide: (id, role) => openGuide(id, role).pipe(Effect.provide(context))
  })
})

/** `Guidance`, over the records and the state of the project of this call. */
export const layerGuidance: Layer.Layer<Guidance, Unavailable, Needs> = Layer.effect(Guidance, make)
