import { Context, Effect, Layer, Stream } from "effect"
import type { Place } from "../core/program/place.ts"
import type { Files } from "../core/services/platform.ts"
import { MachineStore } from "../core/services/store.ts"
import { layerMachineStore } from "../core/state/index.ts"
import { untilDone } from "./once.ts"

/** The store of this computer, opened when somebody asks for it: what only reads on a server goes on without it. */
export const layerStoreWhenAsked = Layer.effect(MachineStore, Effect.gen(function*() {
  const scope = yield* Effect.scope
  const around = yield* Effect.context<Place | Files>()
  const its = yield* untilDone(
    Layer.buildWithScope(layerMachineStore, scope).pipe(
      Effect.map((built) => Context.get(built, MachineStore)),
      Effect.provideContext(around)
    )
  )
  return MachineStore.of({
    rows: (table, where, choose) => Effect.flatMap(its, (store) => store.rows(table, where, choose)),
    row: (table, where, choose) => Effect.flatMap(its, (store) => store.row(table, where, choose)),
    transaction: (body) => Effect.flatMap(its, (store) => store.transaction(body)),
    waitFor: (look) => Effect.flatMap(its, (store) => store.waitFor(look)),
    changes: Stream.unwrap(Effect.map(its, (store) => store.changes)),
    lease: (name, lasts) => Effect.flatMap(its, (store) => store.lease(name, lasts)),
    backup: (path) => Effect.flatMap(its, (store) => store.backup(path))
  })
}))
