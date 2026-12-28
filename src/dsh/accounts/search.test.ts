import { assert, describe, it } from "@effect/vitest"
import { Effect, Schema } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { parseYaml } from "../../core/schema/codec.ts"
import type { UsedNow } from "../../core/accounts/index.ts"
import { Providers } from "../../core/schema/machine/providers.ts"
import { redirectFetch } from "./fixtures/redirect.ts"
import { makeSearchServer, pages, usedInSearch } from "./fixtures/search-server.ts"
import type { SearchAnswer } from "./fixtures/search-server.ts"
import { servedOf } from "./search.ts"

const rows = Effect.runSync(Effect.flatMap(
  Effect.fromResult(parseYaml(readFileSync(join(import.meta.dirname, "../../../providers.yaml"), "utf8"))),
  Schema.decodeUnknownEffect(Providers)
)).providers
const key = "a-made-up-key"

/** One search with the way that a row of providers.yaml gives. */
const search = (id: string, answer?: SearchAnswer) =>
  Effect.gen(function*() {
    const server = yield* makeSearchServer(answer === undefined ? {} : { answer })
    yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
    const { search } = servedOf(rows.find((row) => row.id === id)!)!
    const used = { in: 0, cached: 0, written: 0, out: 0 }
    let searches = 0
    const spent = (now: UsedNow, count: number) => {
      for (const each of ["in", "cached", "written", "out"] as const) used[each] += now[each]
      searches += count
    }
    const found = yield* Effect.result(Effect.tryPromise({
      try: (signal) => search({ key, model: "a-model", query: "why is it so", signal, spent }),
      catch: (error) => error as Error
    }))
    return { asked: server.asked, found, searches, used }
  }).pipe(Effect.scoped)
const refusal = (id: string, answer: SearchAnswer) =>
  Effect.map(search(id, answer), ({ found }) => found._tag === "Failure" ? found.failure.message : "it was found")

describe("the search of a provider", () => {
  it.live("each row that says that it has one is served, with its key, its model, and what it cost", () =>
    Effect.gen(function*() {
      for (const { id, search: says } of rows) {
        assert.isObject(says, id)
        const { asked: [request, ...more], found, searches, used } = yield* search(id)
        assert.lengthOf(more, 0)
        const { "x-api-key": inMessages, "x-goog-api-key": inInteractions, authorization } = request!.headers
        assert.strictEqual([authorization, inMessages, inInteractions].find((one) => one !== undefined), authorization === undefined ? key : `Bearer ${key}`)
        assert.strictEqual(request!.body.model, "a-model")
        assert.include(JSON.stringify(request!.body), "why is it so")
        assert.notInclude(request!.path + JSON.stringify(request!.body), key)
        if (found._tag === "Failure") throw found.failure
        assert.strictEqual(found.success.content, "It is so.")
        // The one that the answer names is first, and each one is there once
        assert.deepStrictEqual(found.success.sources.map(({ url }) => url), [pages[1].url, pages[0].url])
        assert.strictEqual(found.success.sources[0]!.title, "Two")
        assert.deepStrictEqual(used, id === "google-key" ? { ...usedInSearch, written: 0 } : usedInSearch)
        assert.strictEqual(searches, 1)
      }
    }))

  it.live("a plan gets only the fields that its provider lets it have", () =>
    Effect.gen(function*() {
      const { asked: [request] } = yield* search("chatgpt-plan")
      assert.include(request!.body, { store: false, stream: true })
      assert.isArray(request!.body.input)
      assert.notProperty(request!.body, "max_output_tokens")
    }))

  it.live("what a page says of the day and of the text goes with it", () =>
    Effect.gen(function*() {
      const { found } = yield* search("anthropic-key")
      if (found._tag === "Failure") throw found.failure
      assert.deepStrictEqual(found.success.sources[0], { url: pages[1].url, title: "Two", snippet: "so it is", publishedAt: "2025-04-30" })
    }))

  it.live("a long turn that was stopped goes on, and all of it is counted", () =>
    Effect.gen(function*() {
      const paused = { stop_reason: "pause_turn", content: [{ type: "text", text: "First. " }], usage: { input_tokens: 7, output_tokens: 3, server_tool_use: { web_search_requests: 1 } } }
      const { asked, found, searches, used } = yield* search("anthropic-key", (_asked, count) => count === 1 ? { status: 200, body: paused } : undefined)
      if (found._tag === "Failure") throw found.failure
      assert.strictEqual(found.success.content, "First. It is so.")
      assert.strictEqual(used.in, usedInSearch.in + 7)
      assert.strictEqual(searches, 2)
      assert.deepStrictEqual(asked[1]!.body.messages.at(-1), { role: "assistant", content: paused.content })
    }))

  it.live("a refusal is said with no key in it, and a search that failed is not an empty answer", () =>
    Effect.gen(function*() {
      const no = yield* refusal("openai-key", () => ({ status: 401, body: { error: { message: `Incorrect API key provided: ${key}, sk-ab**********cdef` } } }))
      assert.include(no, "the provider answered 401")
      assert.notInclude(no, key)
      assert.notInclude(no, "cdef")
      const failed = { stop_reason: "end_turn", content: [{ type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }], usage: {} }
      assert.include(yield* refusal("anthropic-key", () => ({ status: 200, body: failed })), "the search failed: unavailable")
    }))

  it.live("one that failed says what it used before it did", () =>
    Effect.gen(function*() {
      const says = (found: { readonly _tag: string; readonly failure?: Error }) => found._tag === "Failure" ? found.failure!.message : "it was found"
      const result = { type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }
      const inMessages = yield* search("anthropic-key", () => ({ status: 200, body: { stop_reason: "end_turn", content: [result], usage: { input_tokens: 900, output_tokens: 80 } } }))
      assert.include(says(inMessages.found), "the search failed: unavailable")
      assert.deepStrictEqual([inMessages.used, inMessages.searches], [{ in: 900, cached: 0, written: 0, out: 80 }, 0])

      const paused = { stop_reason: "pause_turn", content: [], usage: { input_tokens: 7, output_tokens: 3, server_tool_use: { web_search_requests: 1 } } }
      const halfway = yield* search("anthropic-key", (_asked, count) => count === 1 ? { status: 200, body: paused } : { status: 529, body: {} })
      assert.include(says(halfway.found), "the provider answered 529")
      assert.deepStrictEqual([halfway.used, halfway.searches], [{ in: 7, cached: 0, written: 0, out: 3 }, 1])

      const call = { type: "web_search_call", status: "completed", action: { type: "search", queries: ["a"] } }
      const failed = { status: "failed", error: { code: "server_error", message: "it broke" }, output: [call], usage: { input_tokens: 900, output_tokens: 80 } }
      for (const body of [failed, [{ type: "response.output_item.done", item: call }, { type: "response.failed", response: { ...failed, output: [] } }]]) {
        const inResponses = yield* search("openai-key", () => ({ status: 200, body }))
        assert.include(says(inResponses.found), "it broke")
        assert.deepStrictEqual([inResponses.used, inResponses.searches], [{ in: 900, cached: 0, written: 0, out: 80 }, 1])
      }

      const broken = { status: "failed", steps: [{ type: "google_search_call", arguments: { queries: ["a"] } }], usage: { total_input_tokens: 900, total_output_tokens: 80 } }
      const inInteractions = yield* search("google-key", () => ({ status: 200, body: broken }))
      assert.include(says(inInteractions.found), "the search failed")
      assert.deepStrictEqual([inInteractions.used, inInteractions.searches], [{ in: 900, cached: 0, written: 0, out: 80 }, 1])
    }))

  it("what each one costs is of its row, with where it is from, and a row that says no has none", () => {
    for (const row of rows) assert.isString(row.source["search"], row.id)
    assert.strictEqual(servedOf({ ...rows[0]!, search: { usd: 0.5 } })?.usd, 0.5)
    assert.isUndefined(servedOf({ ...rows[0]!, search: false }))
    assert.isUndefined(servedOf({ search: { usd: 0 }, reached_by: { adapter: "pi-ai", provider: "nobody" } }))
  })
})
