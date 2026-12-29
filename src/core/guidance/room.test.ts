import { afterAll, assert, beforeAll, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { makeWorld } from "../../../test/support/world.ts"
import { layer as layerGit } from "../../platform/git.ts"
import { layerSystem } from "../../platform/layer.ts"
import { printYaml } from "../schema/codec.ts"
import { Commit } from "../schema/ids.ts"
import type { Need } from "../services/capabilities.ts"
import { Guidance } from "../services/guidance.ts"
import { Git } from "../services/platform.ts"
import { partsOf } from "./brief.ts"
import { address, at, base, changeFile, decisionFile, architectureFile, facturas, itemFile, requestFile, reviewed, submitted, valuesOf } from "./fixtures/facturas.ts"
import type { Asked } from "./fixtures/facturas.ts"

// What is cut when a prompt is too long, where the rest of it is, and what goes in each part.

const has = new Set<Need>(["subagents", "web", "browser", "image-input"])
const text = (what: string, words: number) => Array.from({ length: words }, (_, one) => `${what}${one}`).join(" ")
const now = Effect.suspend(() => TestClock.setTime(new Date(at("11:00")).getTime()))
const briefOf = (who: string) => Effect.flatMap(Guidance, (guidance) => guidance.brief(address(who), has))
const report = text("changed", 60)

const written = (goal: number, over: Asked = {}): Asked => ({
  yaml: { product: ["web"] },
  records: {
    ...changeFile("invoice-dates", { goal: text("goal", goal), left_out: text("out", 30), proof: text("proof", 50) }),
    ...itemFile("WEB-014", "The date of an invoice")
  },
  ...over
})
const failedOnce = Effect.fnUntraced(function*(findings: number, words: number) {
  yield* now
  yield* submitted("invoice-dates", 1, "1".repeat(40), report)
  yield* reviewed("invoice-dates", 1, "failed", {
    findings: Array.from({ length: findings }, (_, one) => ({ id: `f${one + 1}` as never, text: text(`saw${one}n`, 3 * words) }))
  })
})

describe("what is cut", () => {
  for (const [goal, findings, words] of [[50, 3, 15], [30, 3, 20], [120, 2, 10]] as const) {
    it.effect(`not a goal of ${goal} words nor ${findings} findings with ${words} in each part`, () =>
      Effect.gen(function*() {
        yield* failedOnce(findings, words)
        const { text: all } = yield* briefOf("writer/invoice-dates")
        for (const whole of [text("goal", goal), text("out", 30), text("proof", 50)]) assert.include(all, whole)
        for (let one = 0; one < findings; one++) {
          assert.include(all, text(`saw${one}n`, 3 * words))
        }
      }).pipe(Effect.provide(facturas(written(goal)))))
  }

  it.effect("when not even that fits, the longest of those go first", () =>
    Effect.gen(function*() {
      yield* failedOnce(5, 40)
      const { text: all } = yield* briefOf("writer/invoice-dates")
      assert.include(all, text("saw2n", 22))
      assert.include(all, text("goal", 30))
      assert.notInclude(all, text("saw2n", 120))
    }).pipe(Effect.provide(facturas(written(100)))))

  it.effect("each part of a finding is a text of its own, and has its 120 words when there is room", () =>
    Effect.gen(function*() {
      yield* failedOnce(1, 60)
      const { text: all } = yield* briefOf("writer/invoice-dates")
      assert.include(all, text("saw0n", 60))
    }).pipe(Effect.provide(facturas(written(10)))))

  it.effect("the rest of it is in a file that is there", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld({ records: changeFile("invoice-dates", { goal: text("goal", 200) }) })
      const said = yield* Effect.gen(function*() {
        yield* now
        return (yield* briefOf("writer/invoice-dates")).text
      }).pipe(Effect.provide(facturas({ ...written(200), folder: world.project })))
      const [, path = ""] = / … The rest is in `([^`]+)`/.exec(said) ?? []
      assert.strictEqual(path, join(world.project, ".mstack/records/changes/invoice-dates.md"))
      assert.isTrue(existsSync(path))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))

  it.effect("the architecture of a change has its whole path, for a writer that works in a clone", () =>
    Effect.gen(function*() {
      yield* now
      assert.equal((yield* valuesOf("writer/invoice-dates"))["architecture.path"], "/…/facturas/.mstack/records/architecture/adr/2026-12-23-dates.md")
    }).pipe(Effect.provide(facturas({
      records: { ...changeFile("invoice-dates", { architecture: "2026-12-23-dates" }), ...itemFile("WEB-014", "The date"), ...architectureFile("2026-12-23-dates") }
    }))))

  it.effect("the owner's chat, that may be on another computer, gets the command that prints it", () =>
    Effect.gen(function*() {
      yield* now
      assert.include((yield* briefOf("controller")).text, "goal119 … The rest is in `mstack record get project`.")
    }).pipe(Effect.provide(facturas({ project: { goal: text("goal", 200) } }))))
})

describe("the part of the system and the one of the turn", () => {
  const instructions = "Use meters.\n\n**Now**\n\nWe are moving to v2.\n\n**Since your last turn**\n\nNothing."
  const git = Layer.succeed(Git, {
    resolve: () => Effect.succeed(base),
    readFile: (_: string, __: string, path: string) => Effect.succeed(path === "CLAUDE.md" ? instructions : undefined),
    listFiles: () => Effect.succeed(["CLAUDE.md"])
  } as unknown as Git["Service"])

  for (const who of ["line-cto/web", "general-cto", "writer/invoice-dates"]) {
    it.effect(`${who}: a label of the project is not the one of the prompt`, () =>
      Effect.gen(function*() {
        yield* now
        const brief = yield* briefOf(who)
        const { system, turn } = partsOf(brief)
        assert.include(system, instructions)
        assert.match(turn, /^\*\*Now\*\*\n/)
        assert.include(turn, "No unread messages.")
        assert.strictEqual(`${system}\n\n${turn}`, brief.text)
      }).pipe(Effect.provide(facturas(written(20, { git })))))
  }

  it.effect("a prompt with nothing that moves has only the first", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, "1".repeat(40), report)
      const brief = yield* briefOf("reviewer/invoice-dates")
      assert.deepStrictEqual(partsOf(brief), { system: brief.text, turn: "" })
    }).pipe(Effect.provide(facturas(written(20, {
      git: Layer.succeed(Git, {
        resolve: () => Effect.succeed(base),
        readFile: () => Effect.succeed(undefined),
        listFiles: () => Effect.succeed([]),
        mergeBase: () => Effect.succeed(base),
        changedFiles: () => Effect.succeed([]),
        diff: () => Effect.succeed("")
      } as unknown as Git["Service"])
    })))))
})

describe("what the owner adds to how they are written to", () => {
  let folder: string
  let long: string
  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), "mstack-style-"))
    long = mkdtempSync(join(tmpdir(), "mstack-style-"))
    writeFileSync(join(folder, "owner-style.md"), "Trátame de usted siempre.\n")
    writeFileSync(join(long, "owner-style.md"), text("usted", 170))
  })
  afterAll(() => [folder, long].forEach((one) => rmSync(one, { recursive: true, force: true })))
  const chat = (at: () => string, over: Asked = {}) =>
    Layer.unwrap(Effect.sync(() => facturas({ ...over, controller: { folder: at(), chat: { tool: "claude", id: "one" }, projects: [], isPortfolio: false } })))

  it.effect("goes after what mstack says", () =>
    Effect.gen(function*() {
      yield* now
      assert.include((yield* valuesOf("controller"))["owner.style"]!, "Si no sabes algo, dilo en una línea.\nTrátame de usted siempre.")
    }).pipe(Effect.provide(chat(() => folder))))

  it.effect("a team brief gets the same local addition as the controller", () =>
    Effect.gen(function*() {
      const style = (yield* valuesOf("controller"))["owner.style"]!
      assert.include((yield* briefOf("line-cto/web")).system, style)
    }).pipe(Effect.provide(chat(() => folder))))

  it.effect("a supervisor without a controller folder uses only this local project's registration", () =>
    Effect.gen(function*() {
      const path = "/…/facturas"
      writeFileSync(join(folder, "projects.yaml"), printYaml({ format: "2.0", projects: [
        { name: "other", path: "/…/other", host: null, controller: long },
        { name: "remote", path, host: "box", controller: long },
        { name: "facturas", path, host: null, controller: folder }
      ] }))
      const { system } = yield* briefOf("general-cto").pipe(Effect.provide(facturas({ mstackHome: folder, folder: path })))
      assert.include(system, "Si no sabes algo, dilo en una línea.\nTrátame de usted siempre.")
      assert.notInclude(system, "usted0")
    }))

  it.effect("has at most 150 words", () =>
    Effect.gen(function*() {
      yield* now
      const { text: all } = yield* briefOf("controller")
      assert.include(all, `usted149 … The rest is in \`${join(long, "owner-style.md")}\`.`)
      assert.notInclude(all, "usted150")
    }).pipe(Effect.provide(chat(() => long, {
      project: { goal: text("goal", 200) },
      records: Object.assign({}, ...Array.from({ length: 8 }, (_, one) => ({
        ...decisionFile(`2026-12-23-decision-${one}`, "¿Una?"),
        ...requestFile(`2026-12-23-request-${one}`, "Una")
      })))
    }))))
})

describe("the questions of a review of only the difference", () => {
  it.effect("are of what is new since the commit that passed, in a real repository", () =>
    Effect.gen(function*() {
      const world = yield* makeWorld()
      const passed = yield* world.change("invoice-dates", { "web/users.ts": "export const count = 1\n", "web/other.ts": "export const other = 1\n" })
      const last = yield* world.change("invoice-dates", { "web/button.css": "a {}\n" }, passed)
      const questions = (scope: "full" | "difference") =>
        Effect.gen(function*() {
          yield* now
          yield* submitted("invoice-dates", 1, last, report)
          const slots = yield* valuesOf("reviewer/invoice-dates")
          return { danger: slots["review.danger"], pictures: slots["patch.pictures"] }
        }).pipe(Effect.provide(facturas({
          ...written(20, { yaml: { product: ["web"], danger: ["web/users.ts"] } }),
          folder: world.project,
          git: layerGit,
          stage: { "invoice-dates": { stage: "reviewing", scope, ...(scope === "full" ? {} : { passed: Commit.make(passed) }) } }
        })))
      const whole = yield* questions("full")
      assert.deepStrictEqual(whole, { danger: "yes", pictures: "web/button.css" })
      const difference = yield* questions("difference")
      assert.deepStrictEqual(difference, { danger: undefined, pictures: "web/button.css" })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
