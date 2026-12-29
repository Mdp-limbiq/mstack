import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { figuresByDay } from "../../src/core/figures/index.ts"
import { findPlace } from "../../src/core/program/find-place.ts"
import { Place } from "../../src/core/program/place.ts"
import { wordsIn } from "../../src/core/schema/records/record.ts"
import { Files } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { call, calls, gate, makeModelServer, quotaEnded, say, slowDown } from "../support/model-server/index.ts"
import type { ModelRequest } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { startDsh } from "./dsh.ts"
import { layerStoreAt } from "./layer.ts"

const shell = (command: string, input?: number) =>
  call("bash", { command }, input === undefined ? {} : { usage: { input, cached: 0, written: 0 } })
const write = (file_path: string) => call("write", { file_path, content: "x\n" })

/** What each request of a session ends with: the last result, or what mstack or the user said. */
const lastOf = (requests: ReadonlyArray<ModelRequest>) => requests.map(({ conversation }) => conversation.at(-1)?.text ?? "")
const toolsOf = ([request]: ReadonlyArray<ModelRequest>) => request?.tools ?? []

const ofMstack = ["account_status", "brief", "check", "pending_done", "pending_drop", "pending_give", "pending_later", "pending_list", "record_get", "record_list", "record_put", "send", "serve", "status", "submit"]
const files = ["apply_patch", "edit", "glob", "grep", "read", "read_image", "write"]
/** What the guidance of the test says of now. */
const now = "- You owe nothing now."
const jobs = ["job_kill", "job_list", "job_output"]

it.live("what a role has around it in dsh", () =>
  Effect.gen(function*() {
    const world = yield* makeWorld({ inside: outsideTemporary })
    const model = yield* makeModelServer({
      sessions: [
        {
          name: "alone",
          match: "You are `writer/alone`",
          turns: [
            [
              shell("echo \"mark=$MSTACK_SESSION helper=[$(git config credential.helper)]\"; env"),
              write("a.ts"),
              write("b.ts"),
              write("slow.ts"),
              call("subagent", { description: "find it", prompt: "SCOUT: where is it?" }),
              say("I wait for it")
            ],
            [say("It was in `b.ts`")],
            [shell("echo 1", 119_000), shell("echo 2", 121_000), say("A summary of all of it"), say("Done")],
            [slowDown(), say("Done")],
            [quotaEnded({ code: "the_end_of_the_month", message: "the_end_of_the_month: nothing more today" })]
          ]
        },
        {
          name: "many",
          match: "You are `writer/many`",
          turns: [[calls(["a", "b", "c", "d"].map((one) => ({ tool: "subagent", args: { description: one, prompt: `BUSY: ${one}` } }))), say("I wait")]]
        },
        {
          name: "looks",
          match: "You are `writer/looks`",
          turns: ({ conversation }) => {
            const id = /job (mstack-\w+)/.exec(conversation.find(({ kind }) => kind === "user")!.text)![1]!
            const steps = [
              call("bash", { command: "sleep 100", run_in_background: true }),
              call("job_list", {}),
              call("job_output", { job_id: id }),
              call("job_kill", { job_id: id })
            ]
            return steps[conversation.filter(({ kind }) => kind === "result").length] ?? say("Done")
          }
        },
        // They are at work until who started them is closed
        { name: "busy", match: ({ conversation }) => conversation.some(({ text }) => text.includes("BUSY:")), turns: () => say("Late", { hold: gate() }) },
        {
          name: "scout",
          match: ({ conversation }) => conversation.some(({ kind, text }) => kind === "user" && text.includes("SCOUT:")),
          turns: [[say("It is in `b.ts`")]]
        }
      ]
    })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url, join(import.meta.dirname, "plugin/try-roles.ts"), { entry: "roles" })
      yield* dsh.unlessItEnds(store.waitFor(store.row("event", { kind: "session.tried" })))
      const seen = JSON.parse(yield* (yield* Files).read(join(world.state, "seen.json")))
      const ended = (...before: ReadonlyArray<string>) => ({ end: { _tag: "Ended" }, before: ["TurnStarted", ...before] })
      expect(seen).toEqual({
        "it will have": ["subagents", "web"],
        "with a model that is not there": "the account main has no model model-z",
        "it has": ["subagents", "web"],
        alone: ended(),
        "with what its scout found": ended(),
        "a full conversation": ended("Compacted"),
        slower: ended("SlowDown"),
        spent: { end: { _tag: "Quota", code: "the_end_of_the_month", resets_at: null }, before: ["TurnStarted"] },
        "what it used": ["scout", "summary", "turn"],
        "the tokens of its scout and of its summary": [true, true],
        "with no preset": expect.stringContaining("has no preset of mstack"),
        "a child as its parent": expect.stringContaining("has the preset writer-200000"),
        "a child as a reviewer": expect.stringContaining("has the preset reviewer-200000"),
        "many scouts": ended(),
        "idle with scouts at work": false,
        "one that looks for them": ended(),
        "the jobs of mstack": 12
      })

      const alone = model.requestsOf("alone")
      expect(toolsOf(alone)).toEqual([...ofMstack, ...files, ...jobs, "bash", "skill", "subagent", "web_fetch"].sort())
      const [first, shellSaid, told, notAgain, tooSlow, started] = lastOf(alone)
      // The guides of its role, and nothing of the skills of the owner
      expect(first).toContain("- `typescript`:")
      // Its shell says whose it is, and has no key and no way to the owner's
      expect(shellSaid).toMatch(/^mark=[0-9a-f-]{36}:writer\/alone:\S+project helper=\[\]$/m)
      expect(shellSaid).not.toContain("not-a-key")
      expect(shellSaid).not.toMatch(/^MSTACK_ACCOUNT/m)
      expect(told).toContain("a.ts")
      expect(notAgain).toContain("b.ts")
      expect(tooSlow).toContain("slow.ts")
      expect(started).toContain("started subagent")
      const missed = yield* store.rows("event", { kind: "session.moment-missed" })
      expect(missed).toEqual([])

      // At 119,000 tokens nothing happens and at 121,000 it is made short. What is now comes back by itself
      const summary = alone.findIndex(({ conversation }) => conversation.at(-1)?.text.includes("CONTEXT CHECKPOINT"))
      expect(lastOf(alone).slice(summary - 1, summary + 3).map((text) => text.trim().slice(0, 40))).toEqual(["1", expect.anything(), now, "slower"])
      // The summary is asked with the same effort and the same start, so it reads the cache of the conversation
      const reasoning = new Set(alone.map(({ json }) => JSON.stringify([json["thinking"], json["output_config"]])))
      expect([...reasoning]).toEqual([expect.stringContaining("enabled")])

      const scout = model.requestsOf("scout")
      expect(toolsOf(scout)).toEqual(["glob", "grep", "read", "read_image", "web_fetch"])
      expect(scout[0]?.credential).toBe("not-a-key")

      // Three at once, and the fourth one is told to wait
      const [, afterMany] = model.requestsOf("many")
      const answers = afterMany!.conversation.filter(({ kind }) => kind === "result").map(({ text }) => text)
      expect(answers.filter((text) => text.includes("started subagent"))).toHaveLength(3)
      const refused = answers.filter((text) => text.includes("You have 3 subagents at work"))
      expect(refused).toHaveLength(1)

      // It has its own job, and the ones of mstack are not there for it
      const [, itsOwn, list, read, kill] = lastOf(model.requestsOf("looks"))
      expect(itsOwn).toContain("bash-")
      expect(list?.trim()).toMatch(/^bash-\w+ \[bash\] running — sleep 100$/)
      for (const denied of [read, kill]) expect(denied).toMatch(/unknown job mstack-/)

      // What the hooks added is counted as the model got it, from the hook to the figures of the day
      const added = yield* store.rows("event", { kind: "session.words-added" }, { order: ["seq"] })
      // dsh puts a word of its own before what is denied
      const saidIn = (text: string, start: string) => wordsIn(text.slice(text.indexOf(start)))
      const byMany = saidIn(refused[0]!, "You have")
      expect(added.map(({ actor, data }) => [actor, (data as { readonly words: number }).words])).toEqual([
        ["writer/alone", wordsIn(now)],
        ["writer/many", byMany]
      ])
      const days = yield* Effect.provideServiceEffect(figuresByDay(), Place, findPlace({ folder: world.project, project: undefined, env: world.env }))
      // The last one, when the day of UTC changed in the middle
      expect(days.flatMap(({ figures }) => figures.hook_words ?? []).at(-1)).toMatchObject({ sessions_over_the_limit: 0 })
      expect(Math.max(...days.map(({ figures }) => figures.hook_words?.most_in_a_session ?? 0))).toBe(Math.max(wordsIn(now), byMany))

      expect(new Set(alone.map(({ json }) => JSON.stringify([json["system"], json["tools"]]))).size).toBe(1)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoreAt(world.project)))
  }).pipe(Effect.provide(layerSystem)), 60_000)
