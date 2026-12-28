import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import type { World } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import type { DshOptions } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"

// How much of a session is read from the cache: with a script in `cache.test.ts`, and with a real account in `test/live`.

interface Request {
  readonly turn: number
  readonly fresh: number
  readonly cached: number
  readonly written: number
  readonly output: number
}
interface Seen {
  readonly failed?: string
  readonly model: string
  readonly ends: ReadonlyArray<{ readonly _tag: string }>
  readonly requests: ReadonlyArray<Request>
}

const partOf = (requests: ReadonlyArray<Request>) => {
  const cached = requests.reduce((sum, one) => sum + one.cached, 0)
  const all = requests.reduce((sum, one) => sum + one.cached + one.fresh + one.written, 0)
  return all === 0 ? 0 : cached / all
}

export interface Measured {
  readonly model: string
  readonly requests: ReadonlyArray<Request>
  /** From 0 to 1. The first request of the session has nothing to read, and counts too. */
  readonly inTwentyCalls: number
  readonly afterResume: number
}

export const least = 0.9

export const measureCache = Effect.fnUntraced(function*(world: World, modelServer: string, options: DshOptions = {}) {
  return yield* Effect.gen(function*() {
    const store = yield* Store
    const dsh = yield* startDsh(world, modelServer, join(import.meta.dirname, "plugin/try-cache.ts"), options)
    yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
    const seen = JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json"))) as Seen
    if (seen.failed !== undefined) return yield* Effect.die(new Error(seen.failed))
    if (seen.ends.some(({ _tag }) => _tag !== "Ended")) return yield* Effect.die(new Error(`a turn did not end well: ${JSON.stringify(seen.ends)}`))
    const { model, requests } = seen
    const [first] = requests
    const resumed = requests.filter(({ turn }) => turn !== first?.turn)
    return {
      model,
      requests,
      inTwentyCalls: partOf(requests.filter(({ turn }) => turn === first?.turn)),
      afterResume: partOf(resumed)
    } satisfies Measured
  }).pipe(Effect.provide(layerStoreAt(world.project)))
})
