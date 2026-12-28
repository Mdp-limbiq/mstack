import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { layerSystem } from "../../src/platform/layer.ts"
import { nothingLost } from "./nothing-lost.ts"
import { cutTheNetwork } from "./two-computers.ts"

// `test/live/two-computers.ts` cuts it for an hour. Here it is cut for as long as the work of the team lasts, that is more
// than what the connection, the notifier and the lease of whoever is killed wait for.
it.live("the network is cut while everybody works, and nothing is lost or repeated", () =>
  Effect.gen(function*() {
    const result = yield* cutTheNetwork({ lasts: "60 seconds" })
    expect(nothingLost(result).filter(([, holds]) => !holds)).toEqual([])
  }).pipe(Effect.provide(layerSystem)), 1_200_000)
