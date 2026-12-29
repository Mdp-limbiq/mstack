import { Effect, Layer } from "effect"
import { modulesIn } from "../../modules.ts"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import type { ChangeName } from "../schema/ids.ts"
import { Stage, stageOwner } from "../schema/stages.ts"
import { Files, Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeFacts, ChangeNow, StageFile } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { ProjectStore, ProjectTables, ProjectWrites, Reads } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { changedSince, readFacts } from "./facts/read.ts"
import type { FilesSince } from "./facts/read.ts"
import { nextReview } from "./facts/round.ts"
import { ctoOf, reviewerOf } from "./say/who.ts"

export { sentBackOf } from "./facts/last.ts"
export { reportOf, verdictText } from "./say/kept.ts"
export { historyOf } from "./work/history.ts"
export { nameForItem } from "./work/names.ts"
export { finishCut } from "./work/recover.ts"

type Needs = Store | Records | Tree | Git | Files | Place

const loadStages = Effect.map(Effect.promise(() => modulesIn("core/stages", Stage.literals)), (found) =>
  Stage.literals.flatMap((name) => found[name] === undefined ? [] : [found[name].default as StageFile]))

const make = Effect.gen(function*() {
  const context = yield* Effect.context<Needs>()
  const store = yield* Store
  const { path: project } = yield* (yield* Place).project
  const files = yield* loadStages

  const changed = new Map<string, ReadonlyArray<string>>()
  const filesSince: FilesSince = Effect.fnUntraced(function*(change, last) {
    const key = `${change.opened_base}..${last.commit}`
    const known = changed.get(key) ?? (yield* changedSince(project, change, last))
    changed.set(key, known)
    return known
  })

  const stageOf = (facts: ChangeFacts) => {
    const one = files.find(({ holds }) => holds(facts))
    return one === undefined
      ? Effect.fail(new Unavailable({ needs: `the stage of ${facts.change.name}`, says: "this build of mstack has none for its facts" }))
      : Effect.succeed(one)
  }

  const owes = Effect.fnUntraced(function*(stage: Stage, facts: ChangeFacts) {
    if (stage === "approving" && facts.architectureDue?.length) return yield* ctoOf(facts.change)
    const owner = stage === "writing" && facts.reviewResolution?.state === "held" ? "cto" : stageOwner[stage]
    const { writer } = facts.change
    const by = { writer, reviewer: reviewerOf(facts) } as const
    return owner === null ? null : owner === "cto" ? yield* ctoOf(facts.change) : by[owner]
  })

  const look = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, name: ChangeName) {
    const facts = yield* readFacts(reads, name, filesSince)
    const file = yield* stageOf(facts)
    const now: ChangeNow = { stage: file.name, since: file.since(facts), owes: yield* owes(file.name, facts), facts, ...nextReview(facts) }
    return { file, now }
  })

  /** The store as it is inside a transaction: what `announces` reads has to have what was just written. */
  const inside = (tx: ProjectWrites): ProjectStore => ({ ...store, rows: tx.rows, row: tx.row, readText: tx.readText })

  return Stages.of({
    of: (name, tx) => Effect.map(look(tx ?? store, name), ({ now }) => now).pipe(Effect.provideService(Store, tx === undefined ? store : inside(tx)), Effect.provide(context)),
    open: Effect.gen(function*() {
      const rows = yield* store.rows("change", { state: "open" }, { order: ["opened_at", "name"] })
      return yield* Effect.forEach(rows, ({ name }) => Effect.map(look(store, name), ({ now }) => now))
    }).pipe(Effect.provide(context)),
    announce: (tx, change, body) =>
      Effect.gen(function*() {
        const within = <A, E, R>(effect: Effect.Effect<A, E, R>) => effect.pipe(Effect.provideService(Store, inside(tx)), Effect.provide(context))
        const before = yield* within(look(tx, change))
        const result = yield* body
        const { file, now } = yield* within(look(tx, change))
        const messages = file.announces === undefined
          ? []
          : yield* file.announces(now.facts, { stage: before.now.stage, facts: before.now.facts }).pipe(
            Effect.provideService(Store, inside(tx)),
            Effect.provide(context)
          )
        yield* Effect.forEach(messages, tx.send, { discard: true })
        return { result, now }
      }),
    ctoOf: (change) => Effect.provide(ctoOf(change), context)
  })
})

/** The stages of the changes, and who says what when one of them moves. */
export const layerStages = Layer.effect(Stages, make)
