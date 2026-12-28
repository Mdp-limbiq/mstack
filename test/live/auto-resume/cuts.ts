import { Effect } from "effect"
import { existsSync } from "node:fs"
import { join } from "node:path"
import { Store } from "../../../src/core/services/store.ts"
import { layerStoresOf } from "../../path/layer.ts"
import { call, gate, makeModelServer, say } from "../../support/model-server/index.ts"
import type { ModelRequest, Step as Answer } from "../../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../../support/world.ts"
import { seenIn, startTrial, until } from "./dsh.ts"
import type { TrialDsh } from "./dsh.ts"

// One session of a writer, that is cut in a turn, and what a second dsh does with it.

/** Where the first dsh is killed. */
export type Where = "in the answer" | "in a tool" | "before the step"

export const cut = Effect.fnUntraced(function*(where: Where, second: TrialDsh) {
  const world = yield* makeWorld({ inside: outsideTemporary })
  const held = gate()
  const pid = join(world.temporary, "the tool runs")
  const asked: Array<ModelRequest> = []
  let isCut = false
  const model = yield* makeModelServer({
    sessions: [{
      name: "all",
      match: () => true,
      turns: (request): Answer => {
        asked.push(request)
        if (isCut) return say("I went on.")
        return where === "in a tool" ? call("bash", { command: `echo $$ > "${pid}"; exec sleep 600` }) : say("Half of it, and more", { holdInside: held })
      }
    }]
  })
  return yield* Effect.gen(function*() {
    const store = yield* Store
    const first = yield* startTrial(world, model.url, { rows: second.rows ?? {}, step: where === "before the step" ? "beginAndStay" : "begin" })
    yield* first.unlessItEnds(
      where === "in the answer" ? held.arrived : where === "in a tool" ? until(() => existsSync(pid) || undefined) : store.waitFor(store.row("event", { kind: "session.asked", subject: "cut" }))
    )
    yield* first.kill
    isCut = true
    const before = asked.length
    const dsh = yield* startTrial(world, model.url, second)
    yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
    const seen = yield* seenIn(world)
    return {
      seen,
      did: dsh.did(),
      before: asked.slice(0, before),
      after: asked.slice(before)
    }
  }).pipe(Effect.provide(layerStoresOf(world)))
}, Effect.scoped)
