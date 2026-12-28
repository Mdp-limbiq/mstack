import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { badSignIn, call, calls, gate, makeModelServer, quotaEnded, sameStart, say, slowDown } from "./index.ts"
import type { Form, ModelServer } from "./index.ts"

const forms: ReadonlyArray<Form> = ["responses", "messages"]

const ask = (server: ModelServer, form: Form, body: object, signal?: AbortSignal) =>
  fetch(`${server.url}/v1/${form}`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-api-key": "made-up" },
    body: JSON.stringify({ model: "model-a", stream: true, ...body }),
    ...(signal ? { signal } : {})
  })

/** The least that each form needs to ask with a system prompt and one text. */
const prompt = (form: Form, system: string, text: string) =>
  form === "responses"
    ? { instructions: system, input: [{ role: "user", content: [{ type: "input_text", text }] }], reasoning: { effort: "high" } }
    : { system: [{ type: "text", text: system }], messages: [{ role: "user", content: text }], output_config: { effort: "high" } }

interface Seen {
  type: string
  delta?: { text?: string; partial_json?: string } | string
  response?: { output: ReadonlyArray<{ name?: string; arguments?: string }>; usage: object }
  content_block?: { type: string; name?: string }
}

const events = async (response: Response): Promise<ReadonlyArray<Seen>> =>
  (await response.text()).split("\n\n").filter(Boolean).map((block) => JSON.parse(/^data: (.*)$/m.exec(block)![1]!))

/** The text that a client puts together from the pieces. */
const said = (all: ReadonlyArray<Seen>) =>
  all.filter(({ type }) => type === "response.output_text.delta" || type === "content_block_delta")
    .map(({ delta }) => typeof delta === "string" ? delta : delta?.text ?? "").join("")

const promise = <A>(work: () => Promise<A>) => Effect.promise(work)

describe.each(forms)("the scripted model, as %s", (form) => {
  it.live("answers each session with its own script, in pieces, and keeps every byte", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({
        sessions: [
          { name: "writer", match: "writer/late", turns: [[say("Hecho: ñandú 🎉"), say("two")]] },
          { name: "cto", match: "line-cto/web", turns: [[say("three")]] }
        ]
      })
      const body = prompt(form, "You are writer/late", "cuesta $1500")
      const first = yield* promise(() => ask(server, form, body).then(events))
      expect(said(first)).toBe("Hecho: ñandú 🎉")
      expect(first.at(-1)!.type).toBe(form === "responses" ? "response.completed" : "message_stop")
      expect(said(yield* promise(() => ask(server, form, prompt(form, "x", "To line-cto/web")).then(events)))).toBe("three")
      expect(said(yield* promise(() => ask(server, form, body).then(events)))).toBe("two")

      expect(server.requests.map(({ session }) => session)).toEqual(["writer", "cto", "writer"])
      const [one, , two] = server.requests
      expect(one!.body.toString()).toBe(JSON.stringify({ model: "model-a", stream: true, ...body }))
      expect(one).toMatchObject({
        form,
        model: "model-a",
        effort: "high",
        credential: "made-up",
        system: "You are writer/late",
        conversation: [{ kind: "user", text: "cuesta $1500" }],
        outcome: "answered"
      })
      expect(sameStart(one!, two!)).toBe(one!.body.length)
      expect(server.unexpected).toEqual([])
      expect(server.stepsLeft("writer")).toBe(0)
    }))

  it.live("calls tools, and reads what they gave", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({
        sessions: [{
          name: "all",
          match: () => true,
          turns: (request) =>
            request.conversation.at(-1)?.kind === "result"
              ? say(`it said ${request.conversation.at(-1)!.text}`)
              : calls([{ tool: "bash", args: { command: "echo \"$1\"" } }, { tool: "read", args: {} }], { say: "Let me see" })
        }]
      })
      const first = yield* promise(() => ask(server, form, prompt(form, "s", "go")).then(events))
      expect(said(first)).toBe("Let me see")
      const names = form === "responses"
        ? first.at(-1)!.response!.output.map(({ name }) => name).filter(Boolean)
        : first.flatMap(({ content_block }) => content_block?.type === "tool_use" ? [content_block.name] : [])
      expect(names).toEqual(["bash", "read"])

      const result = form === "responses"
        ? {
          input: [
            { type: "function_call", call_id: "c1", name: "bash", arguments: "{\"command\":\"x\"}" },
            { type: "function_call_output", call_id: "c1", output: "fine" }
          ]
        }
        : {
          messages: [
            { role: "assistant", content: [{ type: "tool_use", id: "c1", name: "bash", input: { command: "x" } }] },
            { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: [{ type: "text", text: "fine" }] }] }
          ]
        }
      expect(said(yield* promise(() => ask(server, form, result).then(events)))).toBe("it said fine")
      expect(server.requests[1]!.conversation).toEqual([
        { kind: "call", tool: "bash", id: "c1", text: "{\"command\":\"x\"}" },
        { kind: "result", id: "c1", text: "fine" }
      ])
    }))

  it.live("reads the tools of the head and the ones that came in the middle", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({ aside: () => say("ok") })
      const tool = (name: string) => ({ type: "function", name })
      const body = form === "responses"
        ? {
          tools: [tool("bash")],
          input: [
            { role: "developer", content: "You are writer/late" },
            { type: "additional_tools", role: "developer", tools: [{ type: "namespace", name: "files", tools: [tool("read")] }] }
          ]
        }
        : {
          tools: [tool("bash")],
          messages: [{
            role: "system",
            content: [
              { type: "text", text: "You are writer/late" },
              { type: "tool_addition", tool: { type: "tool_definition", definition: tool("read") } }
            ]
          }]
        }
      yield* promise(() => ask(server, form, body).then(events))
      expect(server.requests[0]).toMatchObject({ tools: ["bash", "read"], system: "You are writer/late", conversation: [] })
    }))

  it.live("refuses as an account with nothing left, a server in a hurry and a bad sign-in do", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({
        sessions: [{ name: "all", match: () => true, turns: [[quotaEnded({ code: "over" }), slowDown({ afterSeconds: 7 }), badSignIn()]] }]
      })
      const seen = yield* promise(async () => {
        const all = []
        for (let index = 0; index < 3; index++) {
          const response = await ask(server, form, prompt(form, "s", "go"))
          const { error } = await response.json() as { error: { code: string } }
          all.push([response.status, error.code, response.headers.get("retry-after")])
        }
        return all
      })
      expect(seen).toEqual([[429, "over", null], [429, "rate_limit_error", "7"], [401, "authentication_error", null]])
      expect(server.requests.map(({ outcome }) => outcome)).toEqual(["refused", "refused", "refused"])
    }))

  it.live("waits for a signal, before the answer and inside it", () =>
    Effect.gen(function*() {
      const before = gate()
      const inside = gate()
      const server = yield* makeModelServer({
        sessions: [{ name: "all", match: () => true, turns: [[say("one two three", { hold: before, holdInside: inside })]] }]
      })
      const asking = yield* Effect.forkChild(promise(() => ask(server, form, prompt(form, "s", "go"))))
      yield* before.arrived
      expect(server.requests[0]!.outcome).toBe("waiting")
      yield* before.open
      const response = yield* Fiber.join(asking)
      yield* inside.arrived
      const reader = response.body!.getReader()
      const start = new TextDecoder().decode((yield* promise(() => reader.read())).value)
      expect(start).toContain("one t")
      expect(start).not.toContain("three")
      yield* inside.open
      yield* promise(async () => {
        while (!(await reader.read()).done);
      })
      expect(server.requests[0]!.outcome).toBe("answered")
    }))

  it.live("breaks in the middle of an answer, and notices a client that leaves", () =>
    Effect.gen(function*() {
      const never = gate()
      const server = yield* makeModelServer({
        sessions: [{ name: "all", match: () => true, turns: [[say("one two", { cut: true }), call("bash", {}, { hold: never })]] }]
      })
      const broken = yield* promise(() => ask(server, form, prompt(form, "s", "go")).then((response) => response.text()).then(() => false, () => true))
      expect(broken).toBe(true)
      expect(server.requests[0]!.outcome).toBe("cut")
      const leaving = new AbortController()
      const asking = yield* Effect.forkChild(
        promise(() => ask(server, form, prompt(form, "s", "go"), leaving.signal).then(() => "answered", () => "left"))
      )
      yield* never.arrived
      leaving.abort()
      expect(yield* Fiber.join(asking)).toBe("left")
      yield* Effect.repeat(Effect.promise(() => new Promise((done) => setImmediate(done))), {
        until: () => server.requests[1]!.outcome === "the client left"
      })
    }))

  it.live("keeps what nobody expected, and answers asides without using the script", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({
        sessions: [{ name: "writer", match: "writer/late", turns: [[say("one")]] }],
        aside: (request) => request.system.includes("title") ? say("A title") : undefined
      })
      const status = (system: string) => promise(() => ask(server, form, prompt(form, system, "go")).then(({ status }) => status))
      expect(yield* status("make a title for writer/late")).toBe(200)
      expect(yield* status("somebody else")).toBe(400)
      expect(yield* status("writer/late")).toBe(200)
      expect(yield* status("writer/late")).toBe(400)
      expect(server.unexpected.map(({ number }) => number)).toEqual([2, 4])
      yield* server.add({ name: "writer", match: "writer/late", turns: [[say("more")]] })
      const waiting = yield* Effect.forkChild(server.waitFor(({ session }) => session === "writer", 3), { startImmediately: true })
      expect(yield* status("writer/late")).toBe(200)
      expect((yield* Fiber.join(waiting)).number).toBe(5)
    }))
})
