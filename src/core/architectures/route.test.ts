import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { defaultMstackYaml, defaultProject } from "../../../test/support/world.ts"
import architecture from "../../programs/architecture.ts"
import { itemFile, layerTeam, refusal } from "../stages/fixtures/team.ts"
import type { TeamOptions } from "../stages/fixtures/team.ts"
import { asked, cto, decides, drops, header, infra, ownerSaid, passes, stageText, web } from "./fixtures/method.ts"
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
