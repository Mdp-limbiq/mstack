import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { Store } from "../services/store.ts"
import { byArchitecture } from "./by-architecture.ts"
import { architectureFiles, dates, datesAgain, worked } from "./fixtures/architecture-work.ts"
import { layerTeam, teamFiles } from "./fixtures/team.ts"

/** The records are real. The cost is only how many rows were given to it: the prices are of who calls. */
const report = Effect.flatMap(Effect.flatMap(Store, (store) => store.rows("usage")), (usage) => byArchitecture(usage, (rows) => rows.length))

const none = { role: null, model: null }

describe("what an architecture used", () => {
  it.effect("adds its architect, its two readings and its three researchers, each one once, and nobody else", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      assert.deepStrictEqual(yield* report, [
        {
          ...none,
          architecture: dates,
          architecture_kind: "target",
          level: 2,
          sessions: 6,
          tokens_in: 11_111_111,
          tokens_cached: 11_000,
          tokens_written: 110,
          tokens_out: 22_222_222,
          searches: 3,
          usd: 8
        },
        {
          ...none,
          architecture: datesAgain,
          architecture_kind: "change",
          level: 1,
          sessions: 1,
          tokens_in: 7,
          tokens_cached: 70,
          tokens_written: 700,
          tokens_out: 7_000,
          searches: 0,
          usd: 1
        }
      ])
    }).pipe(Effect.provide(layerTeam(teamFiles(null, architectureFiles)))))

  it.effect("of one whose record cannot be read, says what it used and neither its kind nor its level", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* worked
      const [first, second] = yield* report
      assert.deepInclude(first, { architecture: dates, architecture_kind: null, level: null, sessions: 6, tokens_in: 11_111_111 })
      assert.deepInclude(second, { architecture: datesAgain, level: 1 })
    }).pipe(Effect.provide(layerTeam(teamFiles(null, { ...architectureFiles, [`architecture/adr/${dates}.md`]: "damaged" })))))

  it.effect("has no line when no architecture used anything", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* report, [])
    }).pipe(Effect.provide(layerTeam(teamFiles(null, architectureFiles)))))
})
