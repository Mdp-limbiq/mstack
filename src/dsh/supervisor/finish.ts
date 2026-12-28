import { Context, Effect, Layer } from "effect"
import { finishInfrastructure } from "../../core/infrastructure/finish.ts"
import { finishIntent } from "../../core/owner/index.ts"
import type { IntentKind, IntentRow } from "../../core/schema/tables/index.ts"
import { finishRelease } from "../../core/releases/propose.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Store } from "../../core/services/store.ts"
import { importModule } from "../../modules.ts"
import type { Ground, Parts } from "./host.ts"

// Step 3 of the recovery, in 02-state.md: each `intent` that has no end is finished by the piece that wrote it.

type Finisher<R = never> = (intent: IntentRow) => Effect.Effect<unknown, { readonly message: string }, R>
export type Finishers<R = never> = Partial<Record<IntentKind, Finisher<R>>>

/** By the kind of the intent. `account` is closed by its own program. */
export class Finish extends Context.Service<Finish, Finishers>()("mstack/Finish") {}

/** A function of another piece, by its name. */
const itsOwn = Effect.fnUntraced(function*(path: string, name: string) {
  const module = importModule(path)
  const its = module === undefined ? undefined : ((yield* Effect.promise(() => module)) as Readonly<Record<string, unknown>>)[name]
  return its === undefined ? yield* new Unavailable({ needs: `\`${name}\` of src/${path}.ts`, says: "this build of mstack does not have it" }) : its
})

/** `finishCut` goes through all of its own, and gives back the ones that it could not end. */
const cutChange: Finisher<Ground | Parts> = (intent) =>
  Effect.gen(function*() {
    // The one before it ended this one too
    if ((yield* (yield* Store).row("intent", { id: intent.id, done_at: null })) === undefined) return
    const finishCut = (yield* itsOwn("core/stages/index", "finishCut")) as Effect.Effect<
      ReadonlyArray<{ readonly intent: IntentRow; readonly error: { readonly message: string } }>,
      Unavailable,
      Ground | Parts
    >
    const left = (yield* finishCut).find((one) => one.intent.id === intent.id)
    if (left !== undefined) return yield* Effect.fail(left.error)
  })

const cutMerge: Finisher<Ground | Parts> = (intent) =>
  Effect.flatMap(itsOwn("core/tree/index", "recoverPublish"), (recoverPublish) => (recoverPublish as Finisher<Ground | Parts>)(intent))

const finishers: Finishers<Ground | Parts> = {
  request: finishIntent,
  answer: finishIntent,
  product: finishIntent,
  open: cutChange,
  abandon: cutChange,
  publish: cutMerge,
  infrastructure: finishInfrastructure,
  release: finishRelease
}

/** `more`: the ones of whoever does those programs in another way. */
export const layerFinish = (more: Finishers<Ground | Parts> = {}) =>
  Layer.effect(Finish, Effect.gen(function*() {
    const services = yield* Effect.context<Ground | Parts>()
    const all = Object.entries({ ...finishers, ...more })
    return Object.fromEntries(all.map(([kind, its]) => [kind, (intent: IntentRow) => Effect.provideContext(its(intent), services)])) as Finishers
  }))
