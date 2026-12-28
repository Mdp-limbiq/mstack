import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { calls, gate, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"

const looks = calls(["a", "b"].map((one) => ({ tool: "subagent", args: { description: one, prompt: `BUSY: ${one}` } })))

it.live("one that is closed or stopped does nothing more, whatever it had at work", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const model = yield* makeModelServer({
      sessions: [
        { name: "scouts", match: "You are `writer/scouts`", turns: [[looks, say("I wait")], [looks, say("I wait")]] },
        ...["told-after", "told-before"].map((name) => ({ name, match: `You are \`writer/${name}\``, turns: [[looks, say("I wait")], [say("Done")]] })),
        // The scouts are at work until somebody ends them
        { name: "busy", match: ({ conversation }) => conversation.some(({ text }) => text.includes("BUSY:")), turns: () => say("Late", { hold: gate() }) }
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-close.ts"))
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      const gone = { open: false, inDsh: false }
      expect(JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))).toEqual({
        "one that does not end": [expect.stringContaining("on purpose"), { open: true, inDsh: true }],
        "and is closed again": ["it did it", gone],
        "its scouts": 2,
        "stopped with scouts": [0, true],
        "its next turn is the one that was asked for": [1, 2, 2],
        "closed with scouts": [0, gone],
        "stopped and then told": [["it did it", "it did it"], "Ended", 0],
        "told and then stopped": [["it did it", "it did it"], "Ended", 0]
      })
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoreAt(world.project)))
  }).pipe(Effect.provide(layerSystem)), 60_000)
