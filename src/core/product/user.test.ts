import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { address, architectureFile, at, base, changeFile, facturas, itemFile, submitted } from "../guidance/fixtures/facturas.ts"
import { Guidance } from "../services/guidance.ts"
import { Git } from "../services/platform.ts"
import { sheetFile } from "./fixtures/files.ts"

/** What the questions of a review read of a change. */
const git = Layer.succeed(Git, {
  resolve: () => Effect.succeed(base),
  readFile: () => Effect.succeed(undefined),
  listFiles: () => Effect.succeed([]),
  mergeBase: () => Effect.succeed(base),
  changedFiles: () => Effect.succeed([{ status: "M", path: "web/lib/dates.ts" }]),
  diff: () => Effect.succeed("diff --git a/web/lib/dates.ts b/web/lib/dates.ts\n--- a/web/lib/dates.ts\n+++ b/web/lib/dates.ts\n@@ -1 +1 @@\n+export const day = 1\n"),
  run: () => Effect.succeed("")
} as unknown as Git["Service"])

const promptOf = (who: string, sheet: Readonly<Record<string, string>>, project: object) =>
  Effect.gen(function*() {
    yield* TestClock.setTime(new Date(at("11:00")).getTime())
    yield* submitted("invoice-dates", 1, "9f8e7d6c5b4a3f2e1d0c9f8e7d6c5b4a3f2e1d0c")
    const { lines } = yield* (yield* Guidance).brief(address(who), new Set())
    return lines.filter(({ source }) => source.split(", ").includes("product.md")).map(({ text }) => text).join("\n")
  }).pipe(Effect.provide(facturas({
    git,
    project,
    records: { ...changeFile("invoice-dates"), ...itemFile("WEB-014", "The invoice shows the day before"), ...architectureFile("2026-12-23-tax"), ...sheet },
    stage: { "invoice-dates": { stage: "reviewing", quick: "passed" } }
  })))

const started = { started_on: "2.0" }
describe("the prompt of an architect", () => {
  const who = "architect/2026-12-23-tax"
  it.effect("names the sheet that the owner closed", () =>
    Effect.map(promptOf(who, sheetFile(), started), (text) =>
      assert.match(text, /`[^`]*product\.md` \(closed\)/)))

  it.effect("also while it is a draft again", () =>
    Effect.map(promptOf(who, sheetFile({ state: "draft" }), started), (text) => assert.include(text, "(draft)")))

  it.effect("has no sheet in a project without Product", () =>
    Effect.map(promptOf(who, sheetFile(), {}), (text) => assert.equal(text, "")))
})

describe("the prompt of the general CTO", () => {
  const who = "general-cto"

  it.effect("says when there is no sheet yet", () =>
    Effect.map(promptOf(who, {}, started), (text) => {
      assert.include(text, "there is none yet")
    }))

  it.effect("has nothing of it in a project that did not start with this mstack", () =>
    Effect.map(promptOf(who, sheetFile(), {}), (text) => assert.equal(text, "")))
})
