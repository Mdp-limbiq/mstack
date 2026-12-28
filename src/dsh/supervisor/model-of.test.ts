import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { layerRecords } from "../../../test/support/records.ts"
import { defaultProject, startingRecords } from "../../../test/support/world.ts"
import { change, opens } from "../../core/accounts/fixtures/team.ts"
import { facturas, researchFile, submitted } from "../../core/guidance/fixtures/facturas.ts"
import { Address } from "../../core/schema/address.ts"
import { Stages } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import { readFacts } from "../../core/stages/facts/read.ts"
import { dates, writer } from "./fixtures/world.ts"
import { modelOf } from "./model-of.ts"

const roles = {
  ...defaultProject.roles,
  writer: {
    model: "of-the-row",
    effort: "medium",
    pool: "main",
    by_kind: { fix: { effort: "low" }, feature: { model: "of-features" } },
    by_danger: { model: "of-danger" }
  }
} as const

/** What a writer works with, in a change that is so. */
const chosen = ({ highRisk, ...change }: { readonly highRisk?: boolean; readonly kind: string; readonly touches: "unknown" | ReadonlyArray<string> }, ...reviews: ReadonlyArray<"passed" | "failed" | "stopped">) =>
  modelOf(writer, "writer", dates).pipe(
    Effect.map(({ effort, model }) => [model, effort]),
    Effect.provide(Layer.mergeAll(
      layerRecords({ files: startingRecords({ roles }), mstackYaml: { danger: ["src/money/"] } }),
      Layer.mock(Stages)({ of: () => Effect.succeed({ facts: { highRisk, change: { ...change, line: "web" }, reviews: reviews.map((state) => ({ state })) } } as never) })
    ))
  )

it.effect("a second opinion is of a model that is not the one of who asks", () =>
  Effect.gen(function*() {
    const of = (id: string) => Effect.map(modelOf(Address.make(`researcher/${id}`), "researcher", null), ({ model }) => model)
    expect(yield* of("2026-12-23-first")).toBe("model-a")
    expect(yield* of("2026-12-23-second")).toBe("model-b")
  }).pipe(Effect.provide(Layer.mergeAll(
    layerRecords({ files: {
      ...startingRecords({ roles: { ...defaultProject.roles, researcher: defaultProject.roles["general-cto"]! } }),
      ...researchFile("2026-12-23-first", "Where is it?", { asked_by: "general-cto" }),
      ...researchFile("2026-12-23-second", "Where is it?", { asked_by: "general-cto", model: "other" })
    } }),
    Layer.mock(Stages)({})
  ))))

describe("the model of a role in a change", () => {
  it.effect("uses the danger model for a submitted infrastructure file with unknown touches", () =>
    Effect.gen(function*() {
      yield* opens(change(dates, null))
      yield* submitted(dates, 1, "1".repeat(40))
      const facts = yield* readFacts(yield* Store, dates, () => Effect.succeed(["pipeline/build.yml"]))
      const chosen = yield* modelOf(writer, "writer", dates).pipe(
        Effect.provide(Layer.mock(Stages)({ of: () => Effect.succeed({ facts } as never) }))
      )
      expect(chosen.model).toBe("of-danger")
    }).pipe(Effect.provide(facturas({ project: { roles }, yaml: { danger_infrastructure: ["pipeline/"] } }))))

  const cases: Readonly<Record<string, readonly [ReturnType<typeof chosen>, readonly [string, string]]>> = {
    "is the one of its row": [chosen({ kind: "docs", touches: "unknown" }), ["of-the-row", "medium"]],
    "is of the kind of its change, and what that does not name is of the row": [chosen({ kind: "fix", touches: "unknown" }), ["of-the-row", "low"]],
    "of a feature": [chosen({ kind: "feature", touches: ["src/web.ts"] }), ["of-features", "medium"]],
    "is of what it touches when an error there costs": [chosen({ kind: "feature", touches: ["src/money/tax.ts"] }), ["of-danger", "medium"]],
    "uses the danger model for High risk even before paths are known": [chosen({ kind: "fix", touches: "unknown", highRisk: true }), ["of-danger", "low"]],
    "stays after one failed review": [chosen({ kind: "fix", touches: "unknown" }, "failed", "stopped", "passed"), ["of-the-row", "low"]],
    "and after two of them, that its CTO decides on": [chosen({ kind: "fix", touches: "unknown" }, "failed", "stopped", "failed"), ["of-the-row", "low"]]
  }
  for (const [name, [found, expected]] of Object.entries(cases)) {
    it.effect(name, () => Effect.map(found, (its) => expect(its).toEqual(expected)))
  }
})
