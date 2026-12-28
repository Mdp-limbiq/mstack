import { Effect } from "effect"
import { Store } from "../../../src/core/services/store.ts"
import { layerStoresOf } from "../../path/layer.ts"
import { makeModelServer } from "../../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../../support/world.ts"
import { seenIn, socketsOf, startTrial } from "./dsh.ts"
import type { Rows } from "./rows.ts"

/** What comes up with these rows, and what listens: as the system has it, and as its JavaScript asked for it. */
export const mount = Effect.fnUntraced(function*(rows: Rows | undefined) {
  const world = yield* makeWorld({ inside: outsideTemporary })
  const model = yield* makeModelServer({ sessions: [] })
  return yield* Effect.gen(function*() {
    const store = yield* Store
    const dsh = yield* startTrial(world, model.url, { ...rows === undefined ? {} : { rows }, step: "look" })
    yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
    return {
      services: (yield* seenIn(world)) as ReadonlyArray<string>,
      sockets: yield* socketsOf(dsh.pid),
      asked: dsh.net().map(({ ev, what }) => `${ev} ${what}`)
    }
  }).pipe(Effect.provide(layerStoresOf(world)))
}, Effect.scoped)
