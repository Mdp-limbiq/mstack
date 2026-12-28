import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, gate, makeModelServer, quotaEnded, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { keys } from "./accounts.ts"
import { startDsh } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"

it.live("asking twice for a session does not touch the one that is open, and one that opens as something else is closed", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const running = gate()
    const moving = gate()
    const model = yield* makeModelServer({
      sessions: [
        {
          name: "one",
          match: "You are `writer/one`",
          turns: [[say("Done")], [call("bash", { command: "echo $MSTACK_SESSION" }, { hold: running }), say("Done")], [quotaEnded({ hold: moving, code: "the_end_of_the_month" }), say("Done")], [say("Done")]]
        },
        { name: "both", match: "You are `writer/both`", turns: () => say("Done") }
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-again.ts"))
      const tried = store.waitFor(store.row("event", { kind: "session.tried" }))
      yield* dsh.unlessItEnds(Effect.raceFirst(tried, Effect.gen(function*() {
        yield* running.arrived
        yield* store.transaction((tx) => tx.event({ actor: "test", kind: "session.asked", subject: "one", data: {} }))
        yield* store.waitFor(store.row("event", { kind: "session.refused" }))
        yield* running.open
        yield* moving.arrived
        yield* store.transaction((tx) => tx.event({ actor: "test", kind: "session.moving", subject: "one", data: {} }))
        yield* store.waitFor(store.row("event", { kind: "session.moved" }))
        yield* moving.open
        yield* tried
      })))
      const isOpen = expect.stringContaining("is open already")
      const asked = (has: string) => [expect.stringContaining(`it opened with ${has}, and that is not what was asked for`), false, false]
      expect(JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))).toEqual({
        "open twice": isOpen,
        "resume what is open": isOpen,
        "it is still open": true,
        "its turn": "Ended",
        "resume in its turn": isOpen,
        "the turn that was running": "Ended",
        "on the account that it has now": { _tag: "Ended" },
        "two at once": [isOpen, "it did it"],
        "the one that opened": "Ended",
        "closed while its account changed": false,
        "closed and resumed at once": "Ended",
        "resumed with another model": ["model-b", "low"],
        "with another model": asked("path-test/model-b, effort high and preset writer-200000"),
        "with another effort": asked("path-test/model-a, effort low and preset writer-200000"),
        "with another preset": asked("path-test/model-a, effort high and preset scout-200000"),
        "resumed with no model": [expect.stringContaining("on purpose"), false, false],
        "and then it comes back": "it did it",
        "in not there": [expect.stringContaining("not there"), false],
        "in a file": [expect.stringContaining("is not a folder"), false],
        "and then in its folder": "it did it"
      })
      const one = model.requestsOf("one")
      // This server is told the effort as the most that the model may think
      const thinking = (json: Readonly<Record<string, unknown>>) => (json["thinking"] as { readonly budget_tokens?: number }).budget_tokens
      expect(one.map(({ json, model }) => [model, thinking(json)])).toEqual([...Array(5).fill(["model-a", 6976]), ["model-b", 2048]])
      expect(one.map(({ credential }) => credential)).toEqual([...Array(4).fill(keys.main), keys.second, keys.main])
      // The shell of the turn that was running still says whose it is
      expect(one[2]?.conversation.at(-1)?.text).toContain(":writer/one:")
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoreAt(world.project)))
  }).pipe(Effect.provide(layerSystem)), 60_000)
