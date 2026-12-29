import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { defaultMstackYaml, defaultProject } from "../../../test/support/world.ts"
import architecture from "../../programs/architecture.ts"
import askOwner from "../../programs/ask-owner.ts"
import { architectureFile, facturas, requestFile } from "../guidance/fixtures/facturas.ts"
import { DatedId } from "../schema/ids.ts"
import { ctoOfChange } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import { itemFile, layerTeam, refusal } from "../stages/fixtures/team.ts"
import type { TeamOptions } from "../stages/fixtures/team.ts"
import { asked, cto, decides, drops, header, infra, ownerAnswers, ownerSaid, passes, stageText, web } from "./fixtures/method.ts"
import { one, owedOf, owes } from "./fixtures/programs.ts"

// Who takes an architecture and who decides it.

const items = {
  ...itemFile({ id: "WEB-001", touches: ["src/dates.txt"] }),
  ...itemFile({ id: "WEB-002", touches: ["deploy/api.yml"] }),
  ...itemFile({ id: "INF-001", line: "infrastructure", touches: ["src/clock.txt"] }),
  ...itemFile({ id: "INF-002", line: "infrastructure", touches: "unknown" })
}
const world: TeamOptions = {
  realRecords: true,
  world: {
    project: { ...defaultProject, lines: ["web", "api", "infrastructure"] },
    records: { ...ownerSaid, ...items },
    mstackYaml: { ...defaultMstackYaml, danger_infrastructure: ["deploy/"] }
  }
}
const test = (name: string, body: Effect.Effect<unknown, unknown, any>) =>
  it.effect(name, () => (body as Effect.Effect<unknown>).pipe(Effect.provide(layerTeam(world) as any)) as Effect.Effect<unknown>, 90_000)


test("routes a stage directly, but only the asker can drop it", Effect.gen(function*() {
  const id = yield* asked("launch", web, { kind: "stage", stage: "1-launch" })
  expect(yield* header("architecture", id)).toMatchObject({ asked_by: web, decided_by: infra })
  expect(yield* owes("pending")).toHaveLength(1)
  yield* passes(id, { stage: stageText(1) })
  expect((yield* owedOf("pending")).map(({ address }) => address).sort()).toEqual([infra, web])
  for (const other of [web, cto]) expect(yield* refusal(one(other, architecture, "decide", { slug: id, why: "I asked" }))).toBe("not-the-decider")
  expect(yield* refusal(drops(id, infra))).toBe("no-such-architecture")
  expect(yield* drops(id, web)).toMatchObject({ state: "superseded" })
  expect(yield* owes("pending")).toEqual([])
}))

describe("a change", () => {
  const routed = (slug: string, its: ReadonlyArray<string>, by = web) => Effect.flatMap(asked(slug, by, { items: its }), (id) => header("architecture", id))
  const yaml = { danger: ["src/**/*.txt"], danger_infrastructure: ["deploy/"] }
  const records = (risk: "Medium" | "High") => ({
    ...requestFile("2026-12-20-dates", "Dates", { risk }),
    ...itemFile({ id: "WEB-014", request: "2026-12-20-dates", touches: ["src/dates.txt"] })
  })

  it.effect("on a danger path is closed by the line CTO at Medium risk", () =>
    Effect.gen(function*() {
      yield* setClock()
      const id = yield* asked("dates", cto, { items: ["WEB-014"] })
      expect(yield* header("architecture", id)).toMatchObject({ asked_by: cto, decided_by: web })
      yield* passes(id)
      const notice = (yield* (yield* Records).list("pending")).find(({ value }) => value.header.holder === cto)
      expect(notice?.value.before).toContain(`${web} decides it`)
      expect(yield* refusal(decides(id, cto))).toBe("not-the-decider")
      yield* decides(id, web)
      expect(yield* header("architecture", id)).toMatchObject({ state: "decided", closed: { by: web } })
    }).pipe(Effect.provide(facturas({ yaml, records: records("Medium") }))))

  it.effect("on a danger path still needs the owner's words at High risk", () =>
    Effect.gen(function*() {
      yield* setClock()
      const slug = yield* asked("dates", cto, { items: ["WEB-014"] })
      yield* passes(slug)
      expect(yield* refusal(decides(slug, web))).toBe("waits-for-owner")
      const { id: decision } = yield* one(web, askOwner, "only", { architecture: slug })
      const words = "Sí, así."
      yield* ownerAnswers(decision, words)
      expect(yield* refusal(one(cto, architecture, "decide", { slug, decision }))).toBe("not-the-decider")
      yield* one(web, architecture, "decide", { slug, decision })
      expect(yield* header("architecture", slug)).toMatchObject({ closed: { by: "owner", words, decision } })
    }).pipe(Effect.provide(facturas({ yaml, records: records("High") }))))

  it.effect("without a danger path stays with the asking CTO", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* routed("dates", ["WEB-014"], cto)).toMatchObject({ decided_by: cto })
    }).pipe(Effect.provide(facturas({ records: records("Medium") }))))

  it.effect("goes to the general CTO when two lines touch danger unless it also touches infrastructure", () =>
    Effect.gen(function*() {
      yield* setClock()
      const both = ["WEB-001", "API-001"]
      expect(yield* routed("one", ["API-002", "WEB-001"], cto)).toMatchObject({ decided_by: web })
      expect(yield* routed("both", both)).toMatchObject({ decided_by: cto })
      expect(yield* routed("deploy", [...both, "WEB-002"])).toMatchObject({ decided_by: infra })
    }).pipe(Effect.provide(facturas({ yaml, records: {
      ...items,
      ...itemFile({ id: "API-001", line: "api", touches: ["src/api/key.txt"] }),
      ...itemFile({ id: "API-002", line: "api", touches: ["docs/"] })
    } }))))

  it.effect("on a danger path follows the writer's CTO even without a line CTO row", () =>
    Effect.gen(function*() {
      yield* setClock()
      const project = yield* header("project")
      const { line } = yield* header("backlog", "WEB-001")
      expect((yield* routed("dates", ["WEB-001"], cto)).decided_by).toBe(ctoOfChange(project, { line }))
    }).pipe(Effect.provide(facturas({ yaml, records: itemFile(), project: { lines: ["web"], roles: {} } }))))

  it.effect("asked before routing keeps the asking CTO on a danger path", () =>
    Effect.gen(function*() {
      yield* setClock()
      const id = DatedId.make("2026-12-20-dates")
      expect(yield* refusal(decides(id, web))).toBe("not-the-decider")
      expect(yield* decides(id, cto)).toMatchObject({ state: "decided" })
    }).pipe(Effect.provide(facturas({ yaml, records: {
      ...itemFile(),
      ...architectureFile("2026-12-20-dates", { state: "proposed", asked_by: cto, items: ["WEB-001"] })
    } }))))

  test("whose items are all of the line of infrastructure, or touch its files, is decided by its CTO", Effect.gen(function*() {
    expect(yield* routed("clock", ["INF-001"])).toMatchObject({ decided_by: infra })
    expect(yield* routed("deploy", ["WEB-002"], cto)).toMatchObject({ decided_by: infra })
    expect(yield* routed("dates", ["WEB-001", "INF-002"])).toMatchObject({ decided_by: web })
    expect(yield* routed("nothing", [])).toMatchObject({ decided_by: web })
  }))

  test("of a product line is of who asked, also when the infrastructure CTO would decide it", Effect.gen(function*() {
    const id = yield* asked("dates", web, { items: ["WEB-001"] })
    expect(yield* passes(id)).toMatchObject({ state: "proposed" })
    expect(yield* refusal(decides(id, infra))).toBe("not-the-decider")
    expect(yield* decides(id)).toMatchObject({ state: "decided" })
  }))
})
