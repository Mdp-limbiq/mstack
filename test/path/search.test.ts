import { expect, it } from "@effect/vitest"
import { Effect, Redacted } from "effect"
import { join } from "node:path"
import { monthRow } from "../../src/core/accounts/index.ts"
import { readOpened } from "../../src/core/records/machine-files.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { AccountId } from "../../src/core/schema/ids.ts"
import { Files } from "../../src/core/services/platform.ts"
import { MachineStore } from "../../src/core/services/store.ts"
import { makeSearchServer, pages, usedInSearch } from "../../src/dsh/accounts/fixtures/search-server.ts"
import type { SearchAnswer } from "../../src/dsh/accounts/fixtures/search-server.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { trySearch } from "../live/search-trial.ts"
import { call, makeModelServer, say } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { keepKey } from "./accounts.ts"
import { layerComputer } from "./computer.ts"
import { redirect } from "./signed-in.ts"

const id = AccountId.make("key-1")
const key = "a-made-up-key"

const searchWith = Effect.fnUntraced(function*(provider: string, model: string, monthly_usd: number, answer?: SearchAnswer) {
  const { home, mstackHome } = yield* makeWorld({ inside: outsideTemporary })
  const files = yield* Files
  yield* files.write(join(mstackHome, "accounts.yaml"), printYaml({
    format: "2.0",
    accounts: [{ id, provider, identity: "k***@example.com", key: `file:${id}`, monthly_usd }],
    pools: { main: { account: id, projects: "all" } }
  }))
  yield* keepKey(mstackHome, id, key)
  const usage = { input: 1000, cached: 0, written: 0, output: 1000 }
  const answers = [[call("web_search", { queries: ["why is it so"] }, { usage }), say("It is so.", { usage })]]
  const server = yield* makeModelServer({ sessions: [{ name: "search", match: () => true, turns: answers }] })
  const search = yield* makeSearchServer({ rest: server.url, ...(answer === undefined ? {} : { answer }) })
  const result = yield* trySearch({ home, account: id, model, effort: "medium", env: { NODE_OPTIONS: `--import=${redirect}`, MSTACK_TEST_MODELS: search.url } })
  const month = yield* Effect.gen(function*() {
    const machine = yield* MachineStore
    const { providers } = yield* readOpened
    const price = providers.find((one) => one.id === provider)!.prices![model]!
    const cost = (used: typeof usedInSearch) => (used.in * price.input + used.cached * price.cached! + used.written * (price.written ?? price.input) + used.out * price.output) / 1e6
    return {
      amount: (yield* machine.row("account_window", monthRow(id)))?.amount,
      turn: 2 * cost({ in: 1000, cached: 0, written: 0, out: 1000 }),
      search: cost(usedInSearch)
    }
  }).pipe(Effect.provide(layerComputer(mstackHome)))
  return { ...result, asked: search.asked, month, server }
})

/** What `account report` says that all of it cost. */
const inReport = (lines: ReadonlyArray<string>) => Number(/`account report` says USD (\S+)\. /.exec(lines.at(-1)!)?.[1])

it.live.each([["openai-key", "gpt-5.6-luna", 0.01], ["anthropic-key", "claude-haiku-4-5", 0.01]] as const)(
  "a role with %s searches with its own account and model, and the month has the price of the search",
  ([provider, model, each]) =>
    Effect.gen(function*() {
      const { asked, isGood, lines, month, server } = yield* searchWith(provider, model, 5)
      expect(server.unexpected).toEqual([])
      expect(asked.map(({ body, headers }) => [body.model, headers["x-api-key"] ?? headers["authorization"]])).toEqual([[model, provider === "openai-key" ? `Bearer ${key}` : key]])
      expect(JSON.stringify(asked[0]!.body)).toContain("why is it so")
      const [before, after] = server.requestsOf("search")
      expect(before!.tools).toContain("web_search")
      expect(after!.conversation.at(-1)!.text).toContain(pages[1].url)
      expect(month.amount).toBeCloseTo(month.turn + month.search + each, 9)
      expect(Math.abs(inReport(lines) - month.amount!)).toBeLessThan(0.0001)
      expect(isGood).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)),
  90_000
)

it.live("a search that failed is of the month too, with what its provider says that it used", () =>
  Effect.gen(function*() {
    const failed = {
      stop_reason: "end_turn",
      content: [{ type: "web_search_tool_result", content: { type: "web_search_tool_result_error", error_code: "unavailable" } }],
      usage: { input_tokens: 1_000_000, output_tokens: 100_000 }
    }
    const { asked, isGood, lines, month, server } = yield* searchWith("anthropic-key", "claude-haiku-4-5", 5, () => ({ status: 200, body: failed }))
    expect(asked).toHaveLength(1)
    expect(server.requestsOf("search").at(-1)!.conversation.at(-1)!.text).toContain("the search failed: unavailable")
    expect(month.amount).toBeCloseTo(month.turn + 1.5, 9)
    expect(Math.abs(inReport(lines) - month.amount!)).toBeLessThan(0.0001)
    expect(isGood).toBe(false)
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)

it.live("a month that is over lets no search out", () =>
  Effect.gen(function*() {
    // The first answer costs more than the limit
    const { asked, isGood, server } = yield* searchWith("openai-key", "gpt-5.6-luna", 0.001)
    expect(asked).toEqual([])
    expect(server.requestsOf("search")).toHaveLength(1)
    expect(isGood).toBe(false)
  }).pipe(Effect.scoped, Effect.provide(layerSystem)), 90_000)
