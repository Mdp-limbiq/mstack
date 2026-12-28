import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, gate, makeModelServer, quotaEnded, say } from "../support/model-server/index.ts"
import type { ModelRequest } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

/** All that a request says after its first part, also what dsh adds by itself. */
const textsOf = ({ json }: ModelRequest) =>
  (json["messages"] as ReadonlyArray<{ readonly role: string; readonly content: string | ReadonlyArray<{ readonly type: string; readonly text?: string }> }>)
    .flatMap(({ content, role }) =>
      typeof content === "string" ? [`${role}: ${content}`] : content.map(({ text, type }) => `${role}: ${text ?? type}`))

it.live("the sessions, the jobs and the sandbox that mstack has inside dsh", () =>
  Effect.gen(function*() {
    const files = yield* Files
    const world = yield* makeWorld({ inside: outsideTemporary })
    const beside = join(world.project, ".mstack/workspaces/beside")
    const write = (name: string) =>
      call("bash", { command: `echo ${name} > "${join(beside, `${name}.txt`)}"; echo no > "${join(world.project, "third.txt")}"` })
    const steered = gate()
    const stopped = gate()
    const model = yield* makeModelServer({
      sessions: [{
        name: "try",
        match: "You are `writer/try`",
        turns: [
          [write("before"), say("one")],
          [say("two", { hold: steered }), say("two and that")],
          [say("three", { hold: stopped })],
          [say("four")],
          [quotaEnded()],
          [write("after"), say("six")],
          [say("A summary of all of it")]
        ]
      }]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-host.ts"))
      const ended = store.waitFor(store.row("event", { kind: "session.tried" }))
      const asked = (turn: string) => store.transaction((tx) => tx.event({ actor: "test", kind: "session.asked", subject: turn, data: {} }))
      yield* Effect.gen(function*() {
        yield* steered.arrived
        yield* asked("second")
        yield* store.waitFor(store.row("event", { kind: "session.steered" }))
        yield* steered.open
        yield* stopped.arrived
        yield* asked("third")
        yield* ended
      }).pipe(Effect.raceFirst(ended), dsh.unlessItEnds)
      yield* stopped.open

      expect(JSON.parse(yield* files.read(join(world.state, "seen.json")))).toEqual({
        opened: [true, "model-a", "high"],
        "a role with no preset": expect.stringMatching(/^Unavailable: .*nobody/),
        "a model that is not there": expect.stringMatching(/^Unavailable: .*model-z/),
        "an effort that it does not have": expect.stringMatching(/^Unavailable: .*max/),
        "not open": expect.stringMatching(/^NotOpen: /),
        "how many are open": 1,
        "first turn": ["Ended", true, true],
        idle: true,
        "compact with nothing in it": "nothing",
        "idle in a turn": false,
        "compact in a turn": expect.stringMatching(/^HostBusy: /),
        "steered turn": "Ended",
        "stopped turn": "Cancelled",
        "an account that is not there": expect.stringMatching(/^Unavailable: .*third/),
        "on another account": "Ended",
        "with nothing left": { _tag: "Quota", code: null, resets_at: null },
        resumed: "Ended",
        compact: "done",
        "a message, before and after that": ["heard", "nowhere"],
        "the same job": true,
        running: ["wait"],
        "running after stop": 0,
        "the other folder": [true, true],
        "a third folder": false,
        "has a schedule": true,
        sandbox: [true, false]
      })

      const asks = model.requestsOf("try")
      const saying = (text: string) => asks.find(({ conversation }) => conversation.at(-1)?.text.includes(text))!
      expect(saying("and also this").session).toBe("try")
      expect(saying("fourth").headers["x-api-key"]).toBe("not-another-key")

      // It came back with the same prompt, the same tools and all of its conversation, and dsh added nothing but the
      // message. A prompt or a folder that is not the same arrives as one more message, and the first part stays as it was
      const [before, after] = [saying("fifth"), saying("sixth")]
      expect(after.system).toBe("You are `writer/try`.")
      expect(after.json["system"]).toEqual(before.json["system"])
      expect(before.tools.filter((name) => /schedule|goal|plugin/.test(name))).toEqual([])
      expect(after.json["tools"]).toEqual(before.json["tools"])
      expect(textsOf(after)).toEqual([...textsOf(before), expect.stringMatching(/^user: sixth$/)])
      expect(model.unexpected).toEqual([])

      const log = yield* dsh.log
      expect(log).toContain("the fiber only ended, and the test stops until it is back")
      expect(log).toContain("the job fails failed")
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 60_000)
