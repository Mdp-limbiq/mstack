import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { ChangeName, Slug } from "../schema/ids.ts"
import type { Need } from "../services/capabilities.ts"
import { Guidance } from "../services/guidance.ts"
import { Git } from "../services/platform.ts"
import { beginReview } from "../stages/fixtures/team.ts"
import { giveVerdict } from "../stages/work/verdict.ts"
import { filledOf } from "./brief.ts"
import { bodyOf } from "./fixtures/texts.ts"
import { address, architectureFile, base, changeFile, facturas, itemFile, submitted, uuid } from "./fixtures/facturas.ts"

const invoiceDates = ChangeName.make("invoice-dates")
const layerGit = Layer.succeed(Git, {
  resolve: () => Effect.succeed(base),
  readFile: (_: string, __: string, file: string) => Effect.succeed(file === "models/page.tla" ? "Covers: web/" : undefined),
  listFiles: () => Effect.succeed([]),
  mergeBase: () => Effect.succeed(base),
  changedFiles: () => Effect.succeed([{ status: "M", path: "web/page.tsx" }]),
  diff: () => Effect.succeed("diff --git a/web/page.tsx b/web/page.tsx\n--- a/web/page.tsx\n+++ b/web/page.tsx\n@@ -1 +1 @@\n-old()\n+showDate(id)\n"),
  run: () => Effect.succeed("")
} as unknown as Git["Service"])
const reviewing = facturas({
  records: {
    ...changeFile("invoice-dates"),
    ...itemFile("WEB-014", "The date of an invoice"),
    ...architectureFile("2026-12-23-dates", { state: "decided", model: "models/page.tla" })
  },
  yaml: { danger_infrastructure: ["web/page.tsx"] },
  git: layerGit
})

describe("the service", () => {
  it.effect("uses the same danger signal for review and the reviewer", () =>
    Effect.gen(function*() {
      const guidance = yield* Guidance
      yield* submitted("invoice-dates", 1, base)
      const { slots } = yield* filledOf(address("reviewer/invoice-dates"), new Set())
      assert.isTrue(yield* guidance.danger(invoiceDates))
      assert.isDefined(slots["review.danger"])
      assert.isUndefined(slots["review.short"])
      assert.propertyVal(slots["patch.pictures"]!, "text", "web/page.tsx")
      assert.propertyVal(slots["patch.models"]!, "text", "models/page.tla")
      assert.isUndefined(slots["patch.callers"])
      assert.isUndefined(slots["patch.judges"])
    }).pipe(Effect.provide(reviewing)))

  for (const highRisk of [true, false]) {
    it.effect(`refuses a pass without both answers for an experiment with ${highRisk ? "a High-risk request" : "a danger path"}`, () =>
      Effect.gen(function*() {
        yield* submitted("invoice-dates", 1, base)
        const { session, commit } = yield* beginReview("invoice-dates")
        const caller = { address: address("reviewer/invoice-dates"), session, change: invoiceDates }
        const result = yield* Effect.flip(giveVerdict({ verdict: "pass", commit, answers: [] }, caller, {
          caller: { _tag: "Role", role: "reviewer", ...caller }, requestId: uuid(10)
        }))
        assert.propertyVal(result, "rule", "review-answers")
        assert.include(result.message, "the question `harm` has no answer")
        assert.include(result.message, "the question `danger` has no answer")
      }).pipe(Effect.provide(facturas({
        git: layerGit,
        project: { level: "experiment" },
        stage: { "invoice-dates": { stage: "reviewing", highRisk } },
        yaml: { danger: highRisk ? [] : ["web/"] }
      }))))
  }

  it.effect("gives a prompt in its two parts, with the tools it lacks", () =>
    Effect.gen(function*() {
      const guidance = yield* Guidance
      yield* submitted("invoice-dates", 1, base)
      const without = yield* guidance.brief(address("reviewer/invoice-dates"), new Set<Need>(["browser"]))
      assert.isTrue(without.text.startsWith(without.system))
      assert.isTrue(without.text.endsWith(without.turn))
      assert.deepStrictEqual(without.missing.map(({ need }) => need), ["image-input"])
      const whole = yield* guidance.brief(address("reviewer/invoice-dates"), new Set<Need>(["browser", "image-input"]))
      assert.deepStrictEqual(whole.missing, [])
    }).pipe(Effect.provide(reviewing)))

  it.effect("offers project adoption and level changes only to the CTOs who may open them", () =>
    Effect.gen(function*() {
      const guidance = yield* Guidance
      for (const role of ["general-cto", "infrastructure-cto", "line-cto"] as const) {
        for (const id of ["adopt-a-project", "change-level"]) {
          const open = guidance.guide(Slug.make(id), role)
          if (role === "general-cto" || role === "infrastructure-cto" && id === "adopt-a-project") assert.isNotEmpty(yield* open)
          else assert.equal((yield* Effect.flip(open))._tag, "Unavailable")
        }
      }
    }).pipe(Effect.provide(facturas())))

  it.effect("lists the guides of a role and opens one", () =>
    Effect.gen(function*() {
      const guidance = yield* Guidance
      const mine = yield* guidance.guides("controller")
      assert.deepStrictEqual(yield* guidance.guides("portfolio-controller"), mine)
      assert.deepStrictEqual(mine.map(({ id }) => id as string), ["adopt-a-project", "change-level", "diagrams", "interview", "owner"])
      assert.strictEqual(yield* guidance.guide(Slug.make("plan"), "line-cto"), bodyOf("plan"))
      assert.includeMembers((yield* guidance.guides("architect")).map(({ id }) => id as string), ["architecture", "architecture-inventory", "diagrams"])
      assert.strictEqual((yield* Effect.flip(guidance.guide(Slug.make("plan"), "reviewer")))._tag, "Unavailable")
      const refused = yield* Effect.flip(guidance.guide(Slug.make("plan"), "controller"))
      assert.strictEqual((refused as { readonly rule?: string }).rule, "not-for-controller")
      assert.strictEqual((yield* Effect.flip(guidance.guide(Slug.make("nothing"), "writer")))._tag, "Unavailable")
    }).pipe(Effect.provide(facturas())))
})
