import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { layerSystem } from "../../src/platform/layer.ts"
import { tryChaos } from "./try.ts"

// The small form of `node test/chaos/run.ts`: the same, with four changes.

it.live("four changes end once each, with something killed every few seconds", () =>
  Effect.gen(function*() {
    const seed = Date.now() % 1_000_000
    const said: Array<string> = []
    const print = (text: string) => Effect.sync(() => void said.push(text))
    const { isGood, lines } = yield* tryChaos({ changes: 4, seed, minutesOfNothing: 5, print, kept: (folder) => void said.push(`all of it is in ${folder}`) })
    expect(isGood, [...said, ...lines, `again: node test/chaos/run.ts --changes 4 --seed ${seed}`].join("\n")).toBe(true)
  }).pipe(Effect.provide(layerSystem)) as Effect.Effect<void, unknown>, 1_500_000)
