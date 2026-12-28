import type { StreamChunk } from "@deepseek-ai/dsh-llm"
import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { layerMachine } from "../../core/accounts/fixtures/computer.ts"
import { keepMonth, layerAccounts, monthIsReached, monthRow } from "../../core/accounts/index.ts"
import type { Key, UsedNow } from "../../core/accounts/index.ts"
import { setMonthly } from "../../core/accounts/fixtures/limit.ts"
import { providers as someProviders } from "../../core/records/fixtures/machine.ts"
import { AccountId } from "../../core/schema/ids.ts"
import type { Accounts } from "../../core/services/accounts.ts"
import { MachineStore } from "../../core/services/store.ts"
import { noPrice, Spending } from "./keys.ts"
import { layerCredentials } from "./store.ts"

const id = AccountId.make("key-1")
const layer = layerAccounts.pipe(Layer.provideMerge(layerCredentials), Layer.provideMerge(layerMachine()))

/** A provider that says how much was used, and how its answer ended. */
const answers = (tokens: Partial<Extract<StreamChunk, { type: "usage" }>["usage"]>, kind: "stop" | "error" = "stop") => async function*(): AsyncGenerator<StreamChunk> {
  yield { type: "text-delta", index: 0, text: "hello" }
  yield { type: "usage", usage: { inputTokens: 0, outputTokens: 0, ...tokens } }
  yield { type: "finish", reason: kind === "stop" ? { kind } : { kind, failure: { code: "SERVER", message: "it broke" } } }
}

const asking = (spending = new Spending()) =>
  Effect.gen(function*() {
    const context = yield* Effect.context<Accounts | MachineStore>()
    const overs: Array<string> = []
    const warned: Array<string> = []
    const uses: Array<UsedNow> = []
    const ask = (given: () => AsyncIterable<StreamChunk>, { account = id, model = "model-a", most = Infinity } = {}) =>
      Effect.promise(async () => {
        const chunks: Array<StreamChunk> = []
        const stream = spending.each({
          account,
          model,
          run: (work) => Effect.runPromiseWith(context)(work),
          over: (until) => void overs.push(until),
          used: (now) => void uses.push(now),
          warn: (text) => void warned.push(text)
        }, given)
        for await (const chunk of stream) {
          chunks.push(chunk)
          if (chunks.length >= most) break
        }
        return chunks
      })
    return { ask, overs, uses, warned }
  })
const spent = Effect.map(Effect.flatMap(MachineStore, (machine) => machine.row("account_window", monthRow(id))), (row) => row?.amount)
const failureOf = (chunks: ReadonlyArray<StreamChunk>) => {
  const last = chunks.at(-1)
  return last?.type === "finish" && last.reason.kind === "error" ? last.reason.failure : undefined
}

describe("a request with a key", () => {
  it.effect("costs its tokens by the price of its model, with the ones that came from the cache and the ones that failed", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { ask, uses } = yield* asking()
      expect(yield* ask(answers({ inputTokens: 1_000_000, cacheReadTokens: 500_000, cacheWriteTokens: 500_000, outputTokens: 1_000_000 }))).toHaveLength(3)
      expect(yield* spent).toBeCloseTo(4, 9)
      yield* ask(answers({ inputTokens: 1_000_000 }, "error"))
      expect(yield* spent).toBeCloseTo(5, 9)
      // Whoever asked left when it had what it wanted
      yield* ask(answers({ inputTokens: 1_000_000 }), { most: 2 })
      expect(yield* spent).toBeCloseTo(6, 9)
      // Each one is told once, as the month counted it
      const failed = { in: 1_000_000, cached: 0, written: 0, out: 0 }
      expect(uses).toEqual([{ in: 1_000_000, cached: 500_000, written: 500_000, out: 1_000_000 }, failed, failed])
    }).pipe(Effect.provide(layer)))

  it.effect("the one that reaches the limit ends, and the next one does not go out until the owner raises it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { ask, overs } = yield* asking()
      expect(failureOf(yield* ask(answers({ outputTokens: 10_000_000 })))).toBeUndefined()
      let asked = 0
      const again = () => (asked += 1, answers({ outputTokens: 1 })())
      expect(failureOf(yield* ask(again))).toMatchObject({ code: monthIsReached, message: expect.stringContaining("USD 20.00 of the 20 of its month") })
      expect([asked, overs.length]).toEqual([0, 1])
      yield* setMonthly(id, 60)
      expect(failureOf(yield* ask(again))).toBeUndefined()
      expect(asked).toBe(1)
    }).pipe(Effect.provide(layer)))

  it.effect("a request over a tier is counted whole at the price of that tier, and the one beside it is not", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { ask } = yield* asking()
      const model = "claude-haiku-5-5"
      const used = { inputTokens: 10_000, cacheReadTokens: 80_000, cacheWriteTokens: 10_000, outputTokens: 1000 }
      yield* ask(answers(used), { model })
      const short = (10_000 * 0.1 + 80_000 * 0.01 + 10_000 * 0.125 + 1000 * 0.5) / 1e6
      expect(yield* spent).toBeCloseTo(short, 9)
      // One token more, and all of it costs five times as much
      yield* ask(answers({ ...used, inputTokens: 10_001 }), { model })
      expect(yield* spent).toBeCloseTo(short + (10_001 * 0.5 + 80_000 * 0.05 + 10_000 * 0.625 + 1000 * 2.5) / 1e6, 9)
    }).pipe(Effect.provide(layerAccounts.pipe(
      Layer.provideMerge(layerCredentials),
      Layer.provideMerge(layerMachine({ providers: someProviders.providers.map((one) => one.id === "keys" ? { ...one, reached_by: { adapter: "pi-ai", provider: "anthropic" }, prices: null } : one) }))
    ))))

  it.effect("does not go out for a model that has no price", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { ask, overs } = yield* asking()
      const failure = failureOf(yield* ask(() => { throw new Error("it was asked") }, { model: "model-z" }))
      expect(failure).toMatchObject({ code: noPrice, message: "keys has no price for model-z, so the monthly limit of key-1 could not be held" })
      expect(overs).toEqual([])
    }).pipe(Effect.provide(layer)))

  it.effect("a plan has no month, and what it used is told all the same", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { ask, uses } = yield* asking()
      expect(yield* ask(answers({ inputTokens: 1_000_000 }), { account: AccountId.make("plan-1"), model: "model-z" })).toHaveLength(3)
      expect(yield* (yield* MachineStore).rows("account_window")).toEqual([])
      expect(uses).toEqual([{ in: 1_000_000, cached: 0, written: 0, out: 0 }])
    }).pipe(Effect.provide(layer)))

  it.effect("what could not be written is not lost: it goes with the next one", () =>
    Effect.gen(function*() {
      yield* setClock()
      const key = { id, provider: "keys", monthly_usd: 20 } as unknown as Key
      const spending = new Spending()
      const warned: Array<string> = []
      const context = yield* Effect.context<Accounts | MachineStore>()
      yield* Effect.promise(async () => {
        await spending.add(async () => "the disk is full" as never, key, 1.5, (text) => void warned.push(text))
        await spending.add((work) => Effect.runPromiseWith(context)(work), key, 0.5, (text) => void warned.push(text))
      })
      expect(yield* spent).toBe(2)
      expect(warned).toEqual(["USD 1.5000 of key-1 were not counted yet: the disk is full"])
      yield* keepMonth(key)
    }).pipe(Effect.provide(layer)))
})
