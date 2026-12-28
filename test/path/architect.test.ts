import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pointText, targetText } from "../../src/core/architectures/fixtures/method.ts"
import { answerDecision } from "../../src/core/owner/decisions.ts"
import { decisionHash, itemOf } from "../../src/core/owner/marks.ts"
import type { Call } from "../../src/core/program/contract.ts"
import { layerRecords } from "../../src/core/records/index.ts"
import { Records } from "../../src/core/services/records.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"
import { ctoThat, didWell, roleIn, tells, wasTold, worldOf } from "./team.ts"

it.live("the owner sees the reader's findings and the proposed target before closing it", () =>
  Effect.gen(function*() {
    const id = `${new Date().toISOString().slice(0, 10)}-cards`
    const world = yield* worldOf()
    const text = "The provider alone stores the card."
    const finding = "The invoice keeps only the last four digits."
    const words = "Sí, que nadie pueda ver el número."
    let decision = ""
    const model = yield* makeModelServer({
      sessions: [
        ctoThat((request) => {
          if (wasTold(request, "Decide how the cards are kept") && !didWell(request, "architecture_ask")) {
            return call("architecture_ask", { slug: "cards", kind: "target", problem: "A customer pays with one touch" })
          }
          if (wasTold(request, `Read architecture ${id}`) && !didWell(request, "architecture_read")) return call("architecture_read", { slug: id })
          if (wasTold(request, finding) && !didWell(request, "ask_owner")) return call("ask_owner", { architecture: id })
          if (wasTold(request, words) && !didWell(request, "architecture_decide")) return call("architecture_decide", { slug: id, decision })
        }),
        roleIn("architect", "architect", { "architecture.slug": id }, (request) => {
          if (!didWell(request, "record_put")) return call("record_put", { kind: "architecture-point", id: "card-kept", rev: 0, record: pointText([], {}, text) })
          return didWell(request, "architecture_submit") ? say("Submitted.") : call("architecture_submit", { text, points: ["card-kept"], target: targetText() })
        }),
        roleIn("reader", "fresh", { "architecture.slug": id }, [[call("review", { text: finding }), say("Reported.")]])
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const records = yield* Records
      const dsh = yield* startDsh(world, model.url, undefined, { entry: "product" })
      yield* tells("Decide how the cards are kept")
      const its = yield* dsh.unlessItEnds(store.waitFor(Effect.map(records.list("decision"), (all) => all.find(({ text }) => text.includes(finding)))))
      decision = its.id
      expect(its.text).toContain(text)
      expect((yield* records.get("architecture", id)).value.header.state).toBe("proposed")
      yield* store.transaction((tx) => tx.put("shown", { item: itemOf("decision", its.id), text_hash: decisionHash(its.value), at: tx.at }))
      const owner: Call = { caller: { _tag: "Controller", tool: "claude", chat: "a" }, requestId: "0b5f3c52-6f6d-4f0e-9a39-6d737461636c" as never }
      yield* answerDecision({ decision: decision as never, option: "A", words }, owner, Effect.void)
      const closed = yield* dsh.unlessItEnds(store.waitFor(Effect.map(records.find("architecture", id), (one) => one?.value.header.closed)))
      expect(closed).toMatchObject({ by: "owner", words, decision })
      expect((yield* records.get("architecture-target")).value.header.from).toBe(id)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerRecords), Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)
