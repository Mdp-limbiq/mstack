import { assert, describe, it } from "@effect/vitest"
import { Result } from "effect"
import { Day } from "../schema/ids.ts"
import { acceptRecord, recordKinds } from "../schema/records/index.ts"
import { itemsOf, milestonesOf, shapeOf, StartWay } from "./fixtures/start-shapes.ts"

// The guide `start-a-project` against the records that it teaches to write.

const day = Day.make("2026-12-24")
const line = "web"

describe("the shape of each way", () => {
  for (const way of StartWay.literals) {
    it(`of ${way} is one that the records accept`, () => {
      const shape = shapeOf(way)
      const milestones = Result.getOrThrow(acceptRecord(recordKinds.milestones, milestonesOf(shape, 2), day))
      assert.deepStrictEqual(milestones.header.milestones.map(({ id }) => id as string), ["m1", "m2"])
      for (const { text } of itemsOf(shape, { line, request: "2026-12-24-cenas" })) Result.getOrThrow(acceptRecord(recordKinds.backlog, text, day))
    })

    it(`of ${way} leaves something to do in m1, and the first item of m2 for when its turn comes`, () => {
      const { items } = shapeOf(way)
      const [first, ...others] = items.filter(({ milestone }) => milestone === "m1")
      assert.deepStrictEqual(others, [])
      // It opens alone, or it says what it waits for
      assert.isTrue(first!.state === "open" ? first!.opens === "itself" : first!.state === "blocked" && first!.blocked_by !== undefined)
      const [next, ...later] = items.filter(({ milestone }) => milestone === "m2")
      if (next === undefined || later.length !== 0) throw new Error(`${way} must start m2 with one item`)
      assert.strictEqual(next.opens, "cto")
      if (next.kind === "feature") {
        assert.strictEqual(next.state, "blocked")
        assert.isString(next.blocked_by)
      } else {
        assert.strictEqual(next.state, "open")
      }
    })
  }
})
