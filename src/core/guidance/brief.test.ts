import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { TestClock } from "effect/testing"
import { parseAddress } from "../schema/address.ts"
import { ChangeName, Commit, Sha256 } from "../schema/ids.ts"
import type { Need } from "../services/capabilities.ts"
import { Duties } from "../services/duties.ts"
import type { OwedNow } from "../services/duties.ts"
import { Guidance } from "../services/guidance.ts"
import { Git } from "../services/platform.ts"
import { MachineStore, Store } from "../services/store.ts"
import { pointText, stageText, targetText } from "../architectures/fixtures/method.ts"
import { runbookFile } from "../operators/fixtures/nights.ts"
import { askFile, sheetFile } from "../product/fixtures/files.ts"
import { filledOf, partsOf } from "./brief.ts"
import {
  address,
  at,
  base,
  changeFile,
  decisionFile,
  architectureFile,
  architectureReviewed,
  architectureText,
  facturas,
  itemFile,
  requestFile,
  researchFile,
  reviewed,
  submitted,
  uuid,
  valuesOf
} from "./fixtures/facturas.ts"
import type { Asked, StageNow } from "./fixtures/facturas.ts"
import { layerAdmission } from "../admission/index.ts"
import flag from "../duties/flag.ts"
import { waitLease } from "./of-controller.ts"
import { Slug } from "../schema/ids.ts"
import { promptSlots } from "./assets.ts"
import { portfolioSlots } from "./of-portfolio.ts"
import { parseTemplate, render, slotsRead } from "./template.ts"
import type { Slots } from "./template.ts"

const every = new Set<Need>(["subagents", "web", "browser", "ios-simulator", "computer-use", "mcp", "image-input", "image-output"])
const long = (what: string) => Array.from({ length: 150 }, (_, at) => `${what}${at}`).join(" ")
const commit = "9f8e7d6c5b4a3f2e1d0c9f8e7d6c5b4a3f2e1d0c"
const now = Effect.suspend(() => TestClock.setTime(new Date(at("11:00")).getTime()))

/** The patch of a change that touches everything that a question is about. */
const everything = "diff --git a/mstack.yaml b/mstack.yaml\n--- a/mstack.yaml\n+++ b/mstack.yaml\n@@ -1 +1 @@\n+export const deleteUser = 1\n"
const gitOf = (instructions?: string) =>
  Layer.succeed(Git, {
    resolve: () => Effect.succeed(base),
    readFile: (_: string, __: string, path: string) => Effect.succeed(path === "models/page.tla" ? "Covers: web/" : path === "CLAUDE.md" ? instructions : undefined),
    listFiles: () => Effect.succeed(instructions === undefined ? [] : ["CLAUDE.md"]),
    mergeBase: () => Effect.succeed(base),
    changedFiles: () => Effect.succeed([{ status: "M", path: "mstack.yaml" }, { status: "M", path: "web/button.tsx" }]),
    diff: () => Effect.succeed(everything),
    run: () => Effect.succeed(Array.from({ length: 9 }, (_, at) => `${commit}:web/caller-${at}.ts\0`).join(""))
  } as unknown as Git["Service"])

const finding = (id: number) => ({ id: `f${id}` as never, text: long("saw") })

/** An architecture of each kind, handed over by its architect, with every text over its limit. */
const ofKinds = ([["tax", "change"], ["goal", "target"], ["next", "stage"]] as const).map(([slug, kind]) => ({ id: `2026-12-23-${slug}`, kind }))
/** One that its four readers have something to read of: a point, what they found in it, and what its architect rejected of that. */
const attacked = {
  ...architectureFile(
    "2026-12-23-bell",
    { state: "proposed", rev: 2, level: 2, points: ["bell-twice"], must_hold: Array.from({ length: 9 }, () => long("hold")), left_out: long("out") },
    `${architectureText.replace("An invoice", long("problem"))}\n## Fresh read\n### Round 1, failed\n\nOf its version 1.\n\n- bell-twice-f1, rejected: It cannot happen\n- whole-f1: It is read from the first\n`
  ),
  "architecture/points/bell-twice.md": pointText([{ at: "today", state: "closed" }], { rev: 1, irreversible: true, from: "2026-12-23-bell", decided: null }, "One line for each notice.")
}
const onBell = { mode: "point", point: Slug.make("bell-twice") } as const

/** What the project has when it has a target, a stage today and something that runs. */
const standing = {
  "system.md": "---\nformat: \"2.0\"\nrev: 1\n---\n# The system\n\n## The web\nOne process.\n",
  "architecture/target.md": targetText({ rev: 3, from: "2026-12-20-old", stage: "1-launch", goal: long("goal") }),
  "architecture/stages/1-launch.md": stageText(1, {
    rev: 2,
    from: "2026-12-20-old",
    state: "current",
    triggers: Array.from({ length: 8 }, (_, at) => ({ id: `t${at}`, measure: long("measure"), unit: "invoices each second", when: "over", near: 8, full: 10, lead: long("lead") }))
  })
}

/** Everything at once, and each text over its limit. */
const full = (over: Asked = {}): Asked => ({
  project: {
    goal: long("goal"),
    reality_test: long("test"),
    environments: ["Development", "Staging", "Production"],
    started_on: "2.0",
    lines: ["web", "api", "jobs", "mail", "docs", "ops"],
    capabilities: { mcp: ["a", "b", "c", "d", "e", "f"].map((name) => ({ name, command: [name], writes: false, roles: ["writer", "reviewer"] })) } as never
  },
  yaml: { product: ["web", "ios", "desktop"], start: long("start") },
  records: {
    ...changeFile("invoice-dates", {
      goal: long("goal"),
      left_out: long("out"),
      proof: long("proof"),
      touches: ["web/"],
      architecture: "2026-12-23-dates"
    }),
    ...Object.fromEntries(
      Array.from({ length: 8 }, (_, at) => Object.entries(changeFile(`other-${at}`, { item: `WEB-10${at}`, touches: ["web/a.ts", "web/b.ts", "web/c.ts", "web/d.ts", "web/e.ts", "web/f.ts"] }))).flat()
    ),
    ...changeFile("before", { outcome: "abandoned" }),
    ...itemFile("WEB-014", "The invoice shows the day before for customers in Asia"),
    ...architectureFile("2026-12-23-dates"),
    ...Object.assign({}, ...ofKinds.map(({ id, kind }) =>
      architectureFile(
        id,
        { kind, stage: kind === "stage" ? "2-growth" : null, state: "proposed", rev: 2, items: ["WEB-014"], must_hold: Array.from({ length: 9 }, () => long("hold")), left_out: long("out") },
        architectureText.replace("An invoice", long("problem"))
      )
    )),
    ...attacked,
    ...standing,
    ...Object.fromEntries(Array.from({ length: 8 }, (_, at) => Object.entries(architectureFile(`2026-12-2${at}-old`, { state: "decided", fresh_read: uuid(1) }, `${architectureText}\n## Fresh read\nIt passed.\n`))).flat()),
    ...runbookFile("copies", {}, "1. Copy it."),
    ...runbookFile("disk", { schedule: null }, "1. Look at it."),
    ...sheetFile({ state: "draft", users: Array.from({ length: 8 }, () => ({ who: long("who"), kind: "person", owner: false, job: long("job") })) }),
    ...askFile("2026-12-23-ficha", long("ficha"), { for: "sheet", requests: ["2026-12-23-request-1"] }),
    ...askFile("2026-12-23-prueba", long("prueba"), { for: "trial", milestone: "m1" }),
    ...askFile("2026-12-23-menu", long("menu")),
    ...researchFile("2026-12-23-zones", long("question"), { decides: long("decides"), known: long("known"), enough: long("enough") }),
    ...Object.fromEntries(
      Array.from({ length: 8 }, (_, at) => [
        ...Object.entries(decisionFile(`2026-12-23-decision-${at}`, `¿${long("pregunta")}?`, { blocks: ["WEB-014"] })),
        ...Object.entries(requestFile(`2026-12-23-request-${at}`, long("pedido")))
      ]).flat()
    )
  },
  stage: { "invoice-dates": { stage: "writing", quick: "failed", full: "failed" } },
  // Who writes and who reviews owe one thing at a time
  owed: ["writer/invoice-dates", "reviewer/invoice-dates", "product/2026-12-23-ficha", "general-cto", "line-cto/web"].flatMap((one) =>
    Array.from({ length: one.includes("cto") ? 8 : 1 }, (_, number) => ({ address: one, says: `duty ${number} of this address, that says what it is about`, since: at("10:42", "2026-12-20") }))
  ),
  controller: { folder: "/…/controladores/facturas", chat: { tool: "claude", id: "chat-1" }, projects: [], isPortfolio: false },
  git: gitOf(),
  ...over
})

/** Two rounds that failed, and a session that got everything while it slept. */
const twoRounds = Effect.fnUntraced(function*() {
  yield* now
  const report = long("changed")
  for (const round of [1, 2]) {
    yield* submitted("invoice-dates", round, commit.replace("9", String(round)), report)
    yield* reviewed("invoice-dates", round, "failed", { findings: Array.from({ length: 8 }, (_, at) => finding(at + 1)) })
  }
  yield* submitted("invoice-dates", 3, commit, report)
  for (const [nth, { id }] of ofKinds.entries()) yield* architectureReviewed(id, 2, 1, "failed", { findings: Array.from({ length: 8 }, (_, at) => finding(at + 1)) }, nth)
  for (const [nth, reader] of ([{ mode: "fresh", point: null }, onBell, { mode: "whole", point: null }] as const).entries()) {
    yield* architectureReviewed("2026-12-23-bell", 1, 1, "failed", { findings: Array.from({ length: 8 }, (_, at) => finding(at + 1)) }, ofKinds.length + nth, reader)
  }
})

const roles = [
  "writer/invoice-dates",
  "reviewer/invoice-dates",
  "line-cto/web",
  "general-cto",
  "infrastructure-cto",
  "controller",
  "researcher/2026-12-23-zones",
  "architect/2026-12-23-tax",
  "architect/2026-12-23-goal",
  "architect/2026-12-23-next",
  "reviewer/architecture/2026-12-23-tax",
  "reviewer/architecture/2026-12-23-bell",
  "reviewer/architecture/2026-12-23-bell/bell-twice",
  "reviewer/architecture/2026-12-23-bell/whole",
  "documenter",
  "operator/nights",
  "product/2026-12-23-ficha",
  "product/2026-12-23-prueba",
  "product/2026-12-23-menu"
] as const

const simple = (over: Asked = {}): Asked => ({
  records: { ...changeFile("invoice-dates"), ...itemFile("WEB-014", "The date of an invoice") },
  git: gitOf(),
  ...over
})
const briefOf = (who: string, has: ReadonlySet<Need> = every) => Effect.flatMap(Guidance, (guidance) => guidance.brief(address(who), has))

describe("the slots", () => {
  const isList = (value: Slots[string]): value is ReadonlyArray<Slots> => Array.isArray(value)
  /** `overlaps` and `overlaps.name`, for a list. */
  const given = (slots: Slots): ReadonlySet<string> =>
    new Set(Object.entries(slots).flatMap(([name, value]) => isList(value) ? [name, ...value.flatMap((one) => Object.keys(one).map((key) => `${name}.${key}`))] : [name]))
  /** `{{#if failed}}` asks for any `failed.…` */
  const isIn = (names: ReadonlySet<string>, name: string) => names.has(name) || [...names].some((one) => one.startsWith(`${name}.`))

  for (const who of roles) {
    it.effect(`${who}: each slot its template reads has a source`, () =>
      Effect.gen(function*() {
        yield* twoRounds()
        yield* (yield* Store).transaction((tx) => tx.event({ actor: "owner", kind: "account.open", subject: "main", data: { account: "main" as never } }))
        const { slots, template } = yield* filledOf(address(who), every)
        const names = given(slots)
        assert.sameMembers([...names], [...promptSlots[parseAddress(address(who)).role]])
        const read = slotsRead(parseTemplate(template.text))
        assert.deepStrictEqual([...read].filter((name) => !isIn(names, name)), [], "with no source")
        const { text } = yield* briefOf(who)
        assert.notMatch(text, /\{\{|undefined|\[object|NaN/)
      }).pipe(Effect.provide(facturas(full({ git: gitOf("Use the metric system.") })))))
  }

  it.effect("the portfolio builder fills exactly the slots known to its prompt", () =>
    Effect.gen(function*() {
      const { slots } = yield* portfolioSlots({ folder: "/…/portfolio", tool: undefined, projects: [] })
      assert.sameMembers([...given(slots)], [...promptSlots["portfolio-controller"]])
    }).pipe(Effect.provide(facturas())))

  for (const [project, expected] of [
    [{}, undefined],
    [{ environments: ["Development"] }, "Development"],
    [{ environments: ["Development", "Production"] }, "Development and Production"],
    [{ environments: ["Development", "Staging", "Production"] }, "Development, Staging and Production"]
  ] as const) {
    it.effect(`shows the project environments to the controller and both CTOs: ${expected ?? "absent"}`, () =>
      Effect.gen(function*() {
        for (const who of ["controller", "general-cto", "infrastructure-cto"]) {
          assert.strictEqual((yield* valuesOf(who))["project.environments"], expected, who)
        }
      }).pipe(Effect.provide(facturas({ project }))))
  }

  it.effect("gives each role only its connected services", () =>
    Effect.gen(function*() {
      yield* twoRounds()
      for (const who of roles) {
        const tools = (yield* valuesOf(who))["project.tools"]
        const role = who.split("/")[0]!
        assert.strictEqual(tools, role === "writer" ? "shared and editor" : ["reviewer", "operator", "researcher", "product"].includes(role) ? "shared" : undefined, who)
      }
    }).pipe(Effect.provide(facturas(full({ project: { capabilities: { mcp: [
      { name: "shared", command: ["read"], writes: false, roles: ["writer", "reviewer", "operator", "researcher", "product"] },
      { name: "editor", command: ["read"], writes: false, roles: ["writer"] }
    ] } } })))))

  it.effect("checks pages and iOS for the three roles that try a product, and pictures only for patch review", () =>
    Effect.gen(function*() {
      yield* twoRounds()
      for (const who of roles) {
        const { missing } = yield* filledOf(address(who), new Set())
        const tries = who.startsWith("product/") || who === "writer/invoice-dates" || who === "reviewer/invoice-dates"
        const needs = tries ? ["browser", "ios-simulator"] : []
        if (who === "reviewer/invoice-dates") needs.push("image-input")
        assert.deepStrictEqual(missing.map(({ need }) => need), needs, who)
        assert.isTrue(missing.every(({ says }) => says.length > 0))
        assert.deepStrictEqual((yield* filledOf(address(who), every)).missing, [], who)
      }
    }).pipe(Effect.provide(facturas(full({ git: gitOf() })))))

  it.effect("absent writer facts are undefined", () =>
    Effect.gen(function*() {
      yield* now
      const values = yield* valuesOf("writer/invoice-dates")
      for (const key of ["failed.round", "architecture.path", "project.instructions", "change.tried_before", "project.tools"]) assert.isUndefined(values[key])
      assert.include(values["now"]!, "Nothing of it is submitted yet.")
    }).pipe(Effect.provide(facturas(simple()))))

  it.effect("the instructions of the project go whole, and do not count for the limit", () =>
    Effect.gen(function*() {
      yield* now
      const { text } = yield* briefOf("writer/invoice-dates")
      assert.include(text, "rule1999")
      assert.notInclude(text, "The rest is in")
    }).pipe(Effect.provide(facturas(simple({ git: gitOf(Array.from({ length: 2000 }, (_, at) => `rule${at}`).join(" ")) })))))

  it.effect("each runbook of the area goes whole, and does not count for the limit", () =>
    Effect.gen(function*() {
      yield* now
      const { system, text, turn } = yield* briefOf("operator/nights")
      for (const value of ["copies", "general-cto", "1. Look.", "step1999", "disk", "line-cto/web", "1. Look at it."]) assert.include(system, value)
      assert.notInclude(text, "of billing")
      assert.notInclude(text, "The rest is in")
      assert.include(turn, "You owe nothing now.")
    }).pipe(Effect.provide(facturas(simple({
      records: {
        ...runbookFile("copies", {}, `1. Look.\n${Array.from({ length: 2000 }, (_, at) => `step${at}`).join(" ")}`),
        ...runbookFile("disk", { schedule: null, cto: "line-cto/web" }, "1. Look at it."),
        ...runbookFile("money", { area: "billing" }, "1. A step of billing.")
      }
    })))))

  it.effect("the words of the owner in a reply go whole, and do not count for the limit", () =>
    Effect.gen(function*() {
      yield* now
      const { text } = yield* briefOf("product/2026-12-23-ficha")
      const words = Array.from({ length: 2000 }, (_, at) => `palabra${at}`).join(" ")
      assert.include(text, words)
      assert.notInclude(text, "The rest is in")
      assert.isUndefined((yield* valuesOf("product/2026-12-23-ficha"))["milestone.title"])
    }).pipe(Effect.provide(facturas(simple({
      records: askFile("2026-12-23-ficha", "La ficha", {
        for: "sheet", requests: ["2026-12-20-uno"],
        replies: [{ by: "controller", rev: 1, at: "2026-12-23T10:00:00.000Z", words: Array.from({ length: 2000 }, (_, at) => `palabra${at}`).join(" ") }]
      })
    })))))

  it.effect("each line says where it comes from", () =>
    Effect.gen(function*() {
      yield* now
      const { lines } = yield* briefOf("writer/invoice-dates")
      const { slots } = yield* filledOf(address("writer/invoice-dates"), every)
      const { lines: mixed } = render({ path: "guidance/roles/writer.md", text: "Goal {{change.goal}}" }, slots)
      assert.equal(mixed[0]!.source, "guidance/roles/writer.md:1, changes/invoice-dates.md")
      assert.deepStrictEqual(lines.filter(({ source, text }) => text.trim() !== "" && source === ""), [])
    }).pipe(Effect.provide(facturas(simple()))))
})

describe("writing for the owner", () => {
  const heading = "**What ends in front of the owner.**"
  const first = "- Español neutro y sin voseo. Di «dinero»."
  const writers = ["general-cto", "line-cto/web", "infrastructure-cto", "product/2026-12-23-ficha", "product/2026-12-23-prueba", "architect/2026-12-23-tax"]
  const projectIn = (owner_language: string) => facturas({
    project: { owner_language },
    records: {
      ...architectureFile("2026-12-23-tax"),
      ...askFile("2026-12-23-ficha", "La ficha", { for: "sheet", requests: ["2026-12-23-request-1"] }),
      ...askFile("2026-12-23-prueba", "La prueba", { for: "trial", milestone: "m1" })
    }
  })

  it.effect("the three CTOs, product and architect get the controller's Spanish style in their system prompts", () =>
    Effect.gen(function*() {
      const style = (yield* valuesOf("controller"))["owner.style"]!
      assert.strictEqual(style.split("\n")[0], first)
      const block = `${heading} A question, a report, the result of a request and a notice are for somebody who does not read code. Write them in Spanish, like this, also when the controller is who shows them:
${style}`
      for (const who of writers) assert.include((yield* briefOf(who)).system, block, who)
    }).pipe(Effect.provide(projectIn("es"))))

  it.effect("the writer and reviewer get no owner style", () =>
    Effect.gen(function*() {
      yield* submitted("invoice-dates", 1, commit)
      for (const who of ["writer/invoice-dates", "reviewer/invoice-dates"]) {
        const { text } = yield* briefOf(who)
        assert.notInclude(text, heading, who)
        assert.notInclude(text, first, who)
      }
    }).pipe(Effect.provide(facturas(simple({ project: { owner_language: "es" } })))))

  it.effect("a language without a style leaves out the block and keeps the language", () =>
    Effect.gen(function*() {
      for (const who of writers) {
        const slots = yield* valuesOf(who)
        assert.strictEqual(slots["owner.language"], "English", who)
        assert.isUndefined(slots["owner.style"], who)
        const { text } = yield* briefOf(who)
        assert.notInclude(text, heading, who)
        assert.notInclude(text, first, who)
      }
    }).pipe(Effect.provide(projectIn("en"))))
})

describe("the same bytes", () => {
  for (const who of roles) {
    it.effect(`${who}: built twice it is the same`, () =>
      Effect.gen(function*() {
        yield* twoRounds()
        const first = yield* briefOf(who)
        const second = yield* briefOf(who)
        assert.strictEqual(second.sha256, first.sha256)
        assert.strictEqual(second.text, first.text)
        assert.strictEqual(first.text, first.text.trim())
      }).pipe(Effect.provide(facturas(full()))))
  }

  it.effect("ten messages and a duty move the message of the turn and not the system part", () =>
    Effect.gen(function*() {
      yield* now
      const store = yield* Store
      const before = partsOf(yield* briefOf("line-cto/web"))
      yield* store.transaction((tx) =>
        Effect.gen(function*() {
          for (let at = 0; at < 10; at++) {
            yield* tx.insert("inbox", {
              message: `00000000-0000-4000-8000-00000000010${at}` as never,
              kind: "notice",
              address: address("line-cto/web"),
              from_address: "general-cto" as never,
              subject: "WEB-014" as never,
              wakes: "no" as never,
              reply_to: null,
              state: "waiting",
              given_to: null,
              attempts: 0,
              body_path: "texts/one" as never,
              body_sha256: "0".repeat(64) as never,
              at: tx.at
            })
          }
        }))
      const after = partsOf(yield* briefOf("line-cto/web"))
      assert.strictEqual(after.system, before.system)
      assert.notStrictEqual(after.turn, before.turn)
      assert.include(after.turn, "Ten unread messages")
      assert.match(after.turn, /^\*\*Now\*\*/)
    }).pipe(Effect.provide(facturas(simple()))))
})

const refusedBy = (who: string) => Effect.map(Effect.flip(briefOf(who)), (error) => error as { readonly rule?: string; readonly _tag: string; readonly says: string })

describe("an address with nobody", () => {
  it.effect("is refused", () =>
    Effect.gen(function*() {
      yield* now
      for (const who of ["writer/nothing", "reviewer/nothing", "line-cto/mobile", "reviewer/invoice-dates", "writer/by-the-cto"]) {
        const { rule } = yield* refusedBy(who)
        assert.strictEqual(rule, "no-such-address", who)
      }
    }).pipe(Effect.provide(facturas(simple({ records: { ...simple().records, ...changeFile("by-the-cto", { writer: "line-cto/web" }) } })))))

  it.effect("and so is a change that is in the records and that nobody works on", () =>
    Effect.gen(function*() {
      yield* now
      for (const who of ["writer/invoice-dates", "reviewer/invoice-dates"]) assert.strictEqual((yield* refusedBy(who)).rule, "no-such-address", who)
    }).pipe(Effect.provide(facturas(simple({ stage: { "invoice-dates": "none" } })))))

  it.effect("an area with no runbook has nobody", () =>
    Effect.gen(function*() {
      yield* now
      assert.strictEqual((yield* refusedBy("operator/ci")).rule, "no-such-address")
    }).pipe(Effect.provide(facturas(simple()))))
})

const oneRound = Effect.fnUntraced(function*(findings = [finding(1)]) {
  yield* now
  yield* submitted("invoice-dates", 1, commit.replace("9", "1"))
  yield* reviewed("invoice-dates", 1, "failed", { findings })
  yield* submitted("invoice-dates", 2, commit)
})
const review = valuesOf("reviewer/invoice-dates")
describe("the reviewer", () => {
  for (const [level, danger, short] of [["experiment", false, true], ["experiment", true, false], ["pilot", false, false]] as const) {
    it.effect(`${level}, danger ${danger}: every review names the judge, only a full one asks about callers, model and picture`, () =>
      Effect.gen(function*() {
        yield* submitted("invoice-dates", 1, commit)
        const { slots, missing } = yield* filledOf(address("reviewer/invoice-dates"), new Set(["browser"]))
        assert.equal(slots["review.short"] !== undefined, short)
        assert.equal(slots["review.danger"] !== undefined, danger)
        assert.isDefined(slots["patch.judges"])
        for (const key of ["patch.callers", "patch.models", "patch.pictures"]) {
          assert.equal(slots[key] !== undefined, !short, key)
        }
        assert.deepStrictEqual(missing.map(({ need }) => need), short ? [] : ["image-input"])
      }).pipe(Effect.provide(facturas(simple({
        project: { level },
        yaml: { product: ["web"], danger: danger ? ["web/"] : [] },
        records: { ...simple().records, ...architectureFile("2026-12-23-dates", { state: "decided", model: "models/page.tla" }) }
      })))))
  }

  it.effect("gets every question that the patch asks for", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, commit)
      const slots = yield* review
      assert.equal(slots["patch.judges"], "mstack.yaml")
      assert.equal(slots["patch.callers"], "web/caller-0.ts, web/caller-1.ts, web/caller-2.ts, web/caller-3.ts, web/caller-4.ts and 4 more")
      assert.equal(slots["patch.pictures"], "web/button.tsx")
      assert.isUndefined(slots["patch.models"])
      assert.equal(slots["review.danger"], "yes")
      assert.isUndefined(slots["review.short"])
      assert.include(slots["round.blocks"]!, "Read everything.")
      assert.equal(slots["workspace.base"], "/…/facturas/.mstack/workspaces/invoice-dates/base")
      assert.isUndefined(slots["failed.findings"])
    }).pipe(Effect.provide(facturas(simple({ yaml: { product: ["web"], danger: ["web/button.tsx"] } })))))

  it.effect("of an experiment on a declared path", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, commit)
      const slots = yield* review
      assert.equal(slots["review.danger"], "yes")
      assert.isUndefined(slots["review.short"])
      assert.isDefined(slots["patch.judges"])
      assert.isDefined(slots["patch.callers"])
    }).pipe(Effect.provide(facturas(simple({ project: { level: "experiment" }, yaml: { danger: ["web/"] } })))))

  it.effect("of an experiment with a High-risk request", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, commit)
      const slots = yield* review
      assert.equal(slots["review.danger"], "yes")
      assert.isUndefined(slots["review.short"])
      assert.isDefined(slots["patch.judges"])
      assert.isDefined(slots["patch.callers"])
    }).pipe(Effect.provide(facturas(simple({
      project: { level: "experiment" },
      stage: { "invoice-dates": { stage: "reviewing", highRisk: true } }
    })))))

  it.effect("of an experiment without either signal, even with deleteUser in the patch", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, commit)
      const slots = yield* review
      assert.equal(slots["review.short"], "yes")
      assert.equal(slots["patch.judges"], "mstack.yaml")
      assert.include((yield* briefOf("reviewer/invoice-dates")).text, "mstack.yaml")
      assert.isUndefined(slots["review.danger"])
    }).pipe(Effect.provide(facturas(simple({ project: { level: "experiment" }, yaml: { product: ["web"] } })))))

  it.effect("in the second round reads the repair", () =>
    Effect.gen(function*() {
      yield* oneRound()
      const slots = yield* review
      assert.equal(slots.round, "2")
      assert.include(slots["failed.findings"]!, "**f1.**")
      assert.include(slots["round.blocks"]!, "what their repair touches.")
    }).pipe(Effect.provide(facturas(simple()))))

  it.effect("asks for excess and all six dispositions even when reading a repair", () =>
    Effect.gen(function*() {
      yield* oneRound()
      const blocks = (yield* review)["round.blocks"]!
      assert.include(blocks, "what to remove")
      assert.include(blocks, "Normal use: block, whether recoverable or irreversible")
      assert.include(blocks, "Rare but possible: list if recoverable; block if irreversible")
      assert.include(blocks, "Only when two failures happen together: discard if recoverable; list, never block, if irreversible")
      assert.include(blocks, "blockers in `findings`")
      assert.include(blocks, "listed cases in `backlog`")
    }).pipe(Effect.provide(facturas(simple()))))

  it.effect("when a commit had passed, reads only what is new", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, commit)
      assert.include((yield* review)["round.blocks"]!, "Another commit passed before, `111111111111`.")
    }).pipe(Effect.provide(facturas(simple({ stage: { "invoice-dates": { stage: "reviewing", scope: "difference", passed: Commit.make("1".repeat(40)) } } })))))
})

describe("the writer", () => {
  it.effect("lacks a browser for a web product", () =>
    Effect.gen(function*() {
      yield* now
      const { missing } = yield* briefOf("writer/invoice-dates", new Set())
      assert.deepStrictEqual(missing.map(({ need }) => need), ["browser"])
    }).pipe(Effect.provide(facturas(simple({ yaml: { product: ["web"] } })))))

  it.effect("sees what a change of its item tried before, and who touches its files", () =>
    Effect.gen(function*() {
      yield* now
      const { slots } = yield* filledOf(address("writer/invoice-dates"), every)
      const text = "{{change.tried_before}}\n{{#each overlaps}}{{name}} {{paths}} {{order}}\n{{/each}}"
      const { lines } = render({ path: "test", text }, slots)
      assert.deepStrictEqual(lines.map((line) => line.text).sort(), [
        "`before`",
        "beside `web/lib/dates.ts` Neither waits for the other.",
        "later `web/lib/dates.ts` It waits for yours."
      ])
    }).pipe(Effect.provide(facturas(simple({
      records: {
        ...simple().records,
        ...changeFile("before", { outcome: "abandoned" }),
        ...changeFile("later", { item: "WEB-020", after: ["invoice-dates"], touches: ["web/lib/"] }),
        ...changeFile("beside", { item: "WEB-021", touches: ["web/lib/dates.ts"] }),
        ...changeFile("apart", { item: "WEB-022", touches: ["api/"] })
      }
    })))))
})

describe("the CTO of a line", () => {
  it.effect("is still the writer's CTO with a single product line", () =>
    Effect.gen(function*() {
      assert.equal((yield* valuesOf("writer/invoice-dates"))["change.cto"], "line-cto/web")
    }).pipe(Effect.provide(facturas(simple({ project: { lines: ["web"] } })))))
})

describe("the general CTO", () => {
  it.effect("has the milestones and the decisions that wait", () =>
    Effect.gen(function*() {
      yield* now
      const slots = yield* valuesOf("general-cto")
      assert.match(slots.milestones!, /.+ \(open, 0 of 1 items done\)\./)
      assert.include(slots["decisions.open"]!, "`decision/2026-12-23-provider`, ¿Con qué servicio? It blocks WEB-014.")
      assert.equal(slots["owner.language"], "Spanish")
    }).pipe(Effect.provide(facturas(simple({ records: { ...simple().records, ...decisionFile("2026-12-23-provider", "¿Con qué servicio?", { blocks: ["WEB-014"] }) } })))))

  it.effect("with none, says so", () =>
    Effect.gen(function*() {
      yield* now
      assert.equal((yield* valuesOf("general-cto"))["decisions.open"], "none.")
    }).pipe(Effect.provide(facturas(simple()))))
})

describe("the controller", () => {
  it.effect("in Codex leaves nothing running", () =>
    Effect.gen(function*() {
      yield* now
      const { text } = yield* briefOf("controller")
      assert.include(text, "there is nothing to leave running")
      assert.notInclude(text, "The wait is")
      assert.include(text, "- Nothing waits for the owner.")
    }).pipe(Effect.provide(facturas(simple({
      controller: { folder: "/c", chat: { tool: "codex", id: "one" }, projects: [], isPortfolio: false },
      records: { ...simple().records, ...requestFile("2026-12-20-invoice-dates", "Fechas", { state: "confirmed", evidence: null }) }
    })))))

  it.effect("knows where a team on a server works", () =>
    Effect.gen(function*() {
      yield* now
      assert.equal((yield* valuesOf("controller"))["project.where"], "the server `box`")
    }).pipe(Effect.provide(facturas(simple({ host: "box" })))))
})

describe("what failed, for the writer", () => {
  const one = (over: StageNow = { stage: "writing" }) => facturas(simple({ stage: { "invoice-dates": over } }))
  const fail = (round: number, submission = round) => reviewed("invoice-dates", round, "failed", { findings: [finding(round)] }, submission)

  it.effect("shows the failed review and checks of the same submission", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, commit)
      yield* fail(1)
      const { text } = yield* briefOf("writer/invoice-dates")
      assert.equal((yield* valuesOf("writer/invoice-dates"))["failed.round"], "1")
      assert.include(text, "its checks failed")
    }).pipe(Effect.provide(one({ stage: "writing", quick: "passed", full: "failed" }))))

  it.effect("two reviews that failed", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, "1".repeat(40))
      yield* fail(1)
      yield* submitted("invoice-dates", 2, commit)
      yield* fail(2)
      const { text } = yield* briefOf("writer/invoice-dates")
      assert.equal((yield* valuesOf("writer/invoice-dates"))["failed.round"], "2")
      assert.include(text, "**f2")
      assert.notInclude(text, "**f1")
    }).pipe(Effect.provide(one())))

  it.effect("after a review that passed nothing of it is left", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, "1".repeat(40))
      yield* fail(1)
      yield* submitted("invoice-dates", 2, "2".repeat(40))
      yield* fail(2)
      yield* submitted("invoice-dates", 3, commit)
      yield* reviewed("invoice-dates", 3, "passed")
      assert.isUndefined((yield* valuesOf("writer/invoice-dates"))["failed.round"])
    }).pipe(Effect.provide(one())))
})

describe("the review that a CTO gave again", () => {
  const says = (to: "reviewer" | "writer", submission: number, text: string, hour: string) =>
    Effect.gen(function*() {
      const store = yield* Store
      const kept = yield* store.keepText(text)
      yield* store.transaction((tx) =>
        tx.insert("direction", {
          change: ChangeName.make("invoice-dates"),
          submission,
          to,
          text_path: kept.path,
          text_sha256: kept.sha256,
          one_more: false,
          by: address("line-cto/web"),
          at: at(hour)
        }))
    })
  it.effect("has what the CTO said, and only of this submission and to its reviewer", () =>
    Effect.gen(function*() {
      yield* now
      yield* submitted("invoice-dates", 1, "1".repeat(40))
      yield* says("reviewer", 1, "Of the one before.", "10:00")
      yield* submitted("invoice-dates", 2, commit)
      yield* says("writer", 2, "To the writer.", "10:20")
      assert.isUndefined((yield* review).directed)
      yield* says("reviewer", 2, "Open the PDF, not only the list.", "10:10")
      const { text } = yield* briefOf("reviewer/invoice-dates")
      assert.include(text, "Open the PDF, not only the list.")
      assert.notInclude(text, "Of the one before.")
      assert.notInclude(text, "To the writer.")
    }).pipe(Effect.provide(facturas(simple()))))
})

describe("an open flag", () => {
  const raise = (subject: string, number: number, state: "open" | "settled" = "open") =>
    Effect.gen(function*() {
      const store = yield* Store
      const kept = yield* store.keepText("something is wrong")
      yield* store.transaction((tx) =>
        tx.insert("flag", { id: uuid(number), subject, text_path: kept.path, text_sha256: kept.sha256, state, settled_by: null, at: tx.at }))
    })
  const told = flag.owes.pipe(Effect.map((all) => all.map(({ address }) => address)), Effect.provide(layerAdmission))

  const pages = {
    ...changeFile("pages", { writer: "documenter", kind: "document", item: null }),
    ...researchFile("2026-12-23-zones", "Where is the zone?"),
    ...researchFile("2026-12-23-of-tax", "Where is the tax?", { asked_by: "architect/2026-12-23-tax" }),
    ...architectureFile("2026-12-23-tax")
  }

  for (const [subject, whose] of [
    ["general-cto", "general-cto"],
    ["checks-time", "general-cto"],
    ["operator/nights", "general-cto"],
    ["invoice-dates", "line-cto/web"],
    ["pages", "general-cto"],
    ["reviewer/invoice-dates", "line-cto/web"],
    ["WEB-014", "line-cto/web"],
    ["api", "line-cto/api"],
    // The one that is stuck does not settle its own
    ["line-cto/api", "general-cto"],
    ["researcher/2026-12-23-zones", "line-cto/web"],
    ["architect/2026-12-23-tax", "line-cto/web"],
    ["reviewer/architecture/2026-12-23-tax", "line-cto/web"],
    ["researcher/2026-12-23-of-tax", "general-cto"]
  ] as const) {
    it.effect(`about ${subject} is of ${whose}`, () =>
      Effect.gen(function*() {
        yield* now
        yield* raise(subject, 1)
        assert.deepStrictEqual(yield* told, [address(whose)])
      }).pipe(Effect.provide(facturas(simple({ records: { ...simple().records, ...pages } })))))
  }

  it.effect("that was settled is of nobody", () =>
    Effect.gen(function*() {
      yield* now
      yield* raise("general-cto", 1, "settled")
      assert.deepStrictEqual(yield* told, [])
    }).pipe(Effect.provide(facturas(simple()))))
})

describe("the wait and the decisions of the owner's chat", () => {
  const chat = { controller: { folder: "/c", chat: { tool: "claude", id: "chat-1" }, projects: [], isPortfolio: false } } as const
  const lease = (name: string, expires: string) =>
    Effect.flatMap(MachineStore, (store) =>
      store.transaction((tx) => tx.insert("lease", { name, holder: "one", expires_at: at(expires) })))

  it.effect("runs while its lease does", () =>
    Effect.gen(function*() {
      yield* now
      yield* lease(waitLease("chat-1"), "11:01")
      const { text } = yield* briefOf("controller")
      assert.include(text, "- The wait is running.")
    }).pipe(Effect.provide(facturas(simple(chat)))))

  it.effect("does not run with a lease that ended, or that is of another chat", () =>
    Effect.gen(function*() {
      yield* now
      yield* lease(waitLease("chat-1"), "10:59")
      yield* lease(waitLease("chat-2"), "11:30")
      const { text } = yield* briefOf("controller")
      assert.include(text, "- The wait is not running.")
    }).pipe(Effect.provide(facturas(simple(chat)))))

  it.effect("a decision that the owner saw is not offered again as new", () =>
    Effect.gen(function*() {
      yield* now
      yield* (yield* Store).transaction((tx) =>
        tx.insert("shown", { item: "decision/2026-12-23-first", text_hash: Sha256.make("0".repeat(64)), at: tx.at }))
      const { text } = yield* briefOf("controller")
      assert.include(text, "- One decision was not shown yet: `decision/2026-12-23-second`.\n")
      assert.include(text, "- The owner saw and did not answer: `decision/2026-12-23-first`.")
    }).pipe(Effect.provide(facturas(simple({
      ...chat,
      records: { ...decisionFile("2026-12-23-first", "¿Una?"), ...decisionFile("2026-12-23-second", "¿Otra?") }
    })))))
})

it.effect("what a duty says goes after \"You owe\"", () =>
  Effect.gen(function*() {
    const duties = yield* Duties
    const all: ReadonlyArray<OwedNow> = yield* duties.now
    assert.lengthOf(all, 1)
    yield* now
    assert.include((yield* briefOf("general-cto")).text, "- You owe the answer to a flag, since 10:42.")
  }).pipe(Effect.provide(facturas(simple({ owed: [{ address: "general-cto", says: "the answer to a flag.", since: at("10:42") }] })))))

it.effect("a duty that waits for the CTO or for the owner is not told as owed, and goes after what is", () =>
  Effect.gen(function*() {
    yield* now
    const { turn } = yield* briefOf("general-cto")
    assert.include(turn, "- You owe the answer to a flag, since 10:42.")
    assert.include(turn, "- It waits for the role above you, and you owe nothing of it until it comes back to you: the change `dates`.")
    assert.include(turn, "- It waits for the owner, and you owe nothing of it until it comes back to you: the request of totals.")
    assert.notInclude(turn, "You owe the change")
    assert.notInclude(turn, "You owe the request")
    assert.isBelow(turn.indexOf("You owe the answer"), turn.indexOf("It waits for"))
    // One that waits for a reply is still its own to move
    assert.include(turn, "- You owe the sheet, since 10:42.")
  }).pipe(Effect.provide(facturas(simple({ owed: [
    { address: "general-cto", says: "the change `dates`.", since: at("10:42"), waits_for: "cto" },
    { address: "general-cto", says: "the request of totals.", since: at("10:42"), waits_for: "owner" },
    { address: "general-cto", says: "the answer to a flag.", since: at("10:42") },
    { address: "general-cto", says: "the sheet.", since: at("10:42"), waits_for: "reply" }
  ] })))))

it.effect("what waits for the limit of its request is neither owed nor unread, and a CTO is told to leave it", () =>
  Effect.gen(function*() {
    yield* now
    const store = yield* Store
    for (const [at, subject] of ["2026-12-20-fechas", "2026-12-20-totales"].entries()) {
      yield* store.transaction((tx) => tx.insert("inbox", {
        message: uuid(at), kind: "request.confirmed", address: address("general-cto"), from_address: address("controller"), subject: subject as never, wakes: "yes",
        reply_to: null, state: "waiting", given_to: null, attempts: 0, body_path: "texts/one" as never, body_sha256: "0".repeat(64) as never, at: tx.at
      }))
    }
    const { turn } = yield* briefOf("general-cto")
    assert.notInclude(turn, "WEB-001")
    assert.include(turn, "- You owe the approval of totals, since 10:42.")
    assert.include(turn, "- The request `2026-12-20-fechas` waits for the limit that the owner put in it, until 13:00 UTC: do nothing of it, of its items or of their changes. It goes on by itself.")
    assert.include(turn, "- One unread message: `request.confirmed` of `2026-12-20-totales` from `controller`.")
    // It has no work of that request, so nobody tells it
    assert.notInclude((yield* briefOf("writer/invoice-dates")).turn, "2026-12-20-fechas")
  }).pipe(Effect.provide(facturas(simple({
    records: {
      ...changeFile("invoice-dates"),
      ...requestFile("2026-12-20-fechas", "Fechas", { state: "confirmed", items: [], evidence: null, limit: { words: "ahora no", not_between: ["10:00", "13:00"], time_zone: "UTC", until_used_percent: null } }),
      ...requestFile("2026-12-20-totales", "Totales", { state: "confirmed", items: [], evidence: null })
    },
    owed: [
      { address: "general-cto", says: "the opening of WEB-001", since: at("10:42"), waits_for: "limit" },
      { address: "general-cto", says: "the approval of totals", since: at("10:42") }
    ]
  })))))
