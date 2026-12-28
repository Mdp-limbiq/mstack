import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pointText } from "../../src/core/architectures/fixtures/method.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { Records } from "../../src/core/services/records.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import type { ModelRequest, Step } from "../support/model-server/index.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, roleIn, tells, wasTold, worldOf } from "./team.ts"

const attack = { id: "f1", blocks: "data-loss", text: "two notices in one second: the second line is lost" }

it.live("three requested readers get independent sessions and only the point reaches its reader", () =>
  Effect.gen(function*() {
    const id = `${new Date().toISOString().slice(0, 10)}-notices`
    const world = yield* worldOf()
    const puts = (rev: number, decided: string) =>
      call("record_put", { kind: "architecture-point", id: "notice-twice", rev, record: pointText([{ at: "today", state: "closed" }], { irreversible: true, rests_on: ["src/dates.txt"] }, decided) })
    const cto = (request: ModelRequest): Step | undefined => {
      if (wasTold(request, "Decide how the notices go") && didWell(request, "architecture_ask") === 0) {
        return call("architecture_ask", { slug: "notices", problem: "A notice goes twice" })
      }
      if (!wasTold(request, `Read architecture ${id}`)) return
      const scopes = [{}, { whole: true }, { point: "notice-twice" }]
      const next = scopes[didWell(request, "architecture_read")]
      if (next) return call("architecture_read", { slug: id, ...next })
      if (["fresh", "whole", "point-notice-twice"].every((scope) => wasTold(request, `reviewer/architecture/${id}/${scope}/`)) && didWell(request, "architecture_decide") === 0) {
        return call("architecture_decide", { slug: id, why: "The reader found a case for the backlog." })
      }
    }
    const model = yield* makeModelServer({
      sessions: [
        ctoThat(cto),
        roleIn("architect", "architect", { "architecture.slug": id }, (request) => {
          if (didWell(request, "record_put") === 0) return puts(0, "One line for each notice.")
          return didWell(request, "architecture_submit") === 0
            ? call("architecture_submit", { text: "The full proposal.", points: ["notice-twice"] }) : say("I handed it over.")
        }),
        ...(["fresh", "whole", "point"] as const).map((mode) => roleIn(mode, mode, { "architecture.slug": id }, (request) =>
          didWell(request, "review") === 0 ? call("review", { text: mode === "point" ? attack.text : "No findings." }) : say("I said it.")))
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const records = yield* Records
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* tells("Decide how the notices go")
      yield* dsh.unlessItEnds(store.waitFor(Effect.map(records.find("architecture", id), (one) => (one?.value.header.state === "decided" ? true : undefined))))

      const sessions = yield* store.rows("session", { role: "reviewer" })
      expect(new Set(sessions.map(({ address }) => address)).size).toBe(3)
      expect(new Set(sessions.map(({ id }) => id)).size).toBe(3)
      const point = model.requestsOf("point")[0]!.system
      expect(point).toContain("One line for each notice.")
      for (const hidden of ["The full proposal.", "A notice goes twice", `${id}.md`]) expect(point).not.toContain(hidden)
      expect((yield* records.get("architecture", id)).text).toContain(attack.text)
      expect(yield* store.rows("session", { address: `architect/${id}` as never })).toHaveLength(1)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerRecords), Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)
