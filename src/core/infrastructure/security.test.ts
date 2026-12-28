import { describe, expect, it } from "@effect/vitest"
import { Effect, Result } from "effect"
import { defaultProject } from "../../../test/support/world.ts"
import { asked, cto, header, ownerSaid, target, targetText } from "../architectures/fixtures/method.ts"
import { submits } from "../architectures/fixtures/programs.ts"
import { architectOf } from "../architectures/messages.ts"
import { layerSystem } from "../../platform/layer.ts"
import { parseMarkdown } from "../schema/codec.ts"
import { Day } from "../schema/ids.ts"
import { acceptRecord, runbookRecord } from "../schema/records/index.ts"
import { Records } from "../services/records.ts"
import { layerTeam } from "../stages/fixtures/team.ts"
import { emptyParts, firstLeakRunbook, keepLeakRunbook, leakParts, templateOf } from "./leak-runbook.ts"


const day = Day.make("2026-12-23")
const test = (name: string, body: Effect.Effect<unknown, unknown, any>, records: Readonly<Record<string, string>> = ownerSaid) =>
  it.effect(name, () =>
    (body as Effect.Effect<unknown>).pipe(
      Effect.provide(layerTeam({ realRecords: true, world: { project: { ...defaultProject, lines: ["web", "api"] }, records } }) as any)
    ) as Effect.Effect<unknown>, 60_000)
const { "runbooks/leak.md": template, ...noRunbook } = ownerSaid
const parsed = Result.getOrThrow(parseMarkdown(template))
const without = (part: string, instead = "") => template.replace(new RegExp(`(## ${part}\\n)[\\s\\S]*?(?=\\n## |$)`), `$1${instead}\n`)

describe("the leak runbook", () => {
  it("comes with its six parts written, and one with only what is left to fill is empty", () => {
    expect(emptyParts(parsed)).toEqual([])
    expect(emptyParts(undefined)).toEqual(leakParts)
    const cut = Result.getOrThrow(parseMarkdown(without("Another one", "\n- To fill: which store")))
    expect(emptyParts(cut)).toEqual(["Another one"])
  })

  it.effect("and the step of the owner are records that can be written as they are", () =>
    Effect.gen(function*() {
      const { content, path } = yield* firstLeakRunbook(day)
      expect(path).toBe("runbooks/leak.md")
      expect(content).toBe(template)
      const step = yield* templateOf("bootstrap")
      expect(Result.isSuccess(acceptRecord(runbookRecord, step, day))).toBe(true)
      expect([...step.matchAll(/^## (.*)$/gm)].map(([, heading]) => heading)).toEqual([
        "What to create", "With which name", "What to click", "What to leave off", "What to turn on so that its use is logged", "What to check at the end"
      ])
    }).pipe(Effect.provide(layerSystem)))

  test("is installed once on upgrade", Effect.gen(function*() {
    const id = yield* asked("target", cto, { kind: "target" })
    // A change does not need it
    const change = yield* asked("dates")
    yield* submits(architectOf(change), change)
    // What an upgrade does for a project of before
    expect(yield* keepLeakRunbook(day)).toBe(true)
    expect(yield* keepLeakRunbook(day)).toBe(false)
    yield* submits(architectOf(id), id, { target: targetText() })
  }), noRunbook)

})

describe("the credentials of an architecture", () => {
  test("keeps credential names in the header", Effect.gen(function*() {
    const id = yield* asked("dates")
    const good = { name: "MAIL_KEY", rotation: { due: "2027-06-01", how: "runbooks/rotate-mail.md" }, logged_in: "The log of the provider" }
    const ends = { name: "the release", rotation: { expires: "with each job" }, logged_in: "The log of the run" }
    yield* submits(architectOf(id), id, { credentials: [good, ends] })
    expect((yield* header("architecture", id)).credentials).toEqual([good, ends])
    expect(yield* (yield* Records).check()).toEqual([])
  }))
})
