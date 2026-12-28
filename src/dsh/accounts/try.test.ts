import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted, Schema } from "effect"
import { readFileSync } from "node:fs"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { badSignIn, makeModelServer, quotaEnded, say, serverFailed, slowDown } from "../../../test/support/model-server/index.ts"
import type { ModelRequest, Step } from "../../../test/support/model-server/index.ts"
import { layerMachine } from "../../core/accounts/fixtures/computer.ts"
import { monthRow } from "../../core/accounts/index.ts"
import { withPrices } from "../../core/accounts/prices.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import { Time } from "../../core/schema/ids.ts"
import { Providers } from "../../core/schema/machine/providers.ts"
import type { Account, Provider } from "../../core/schema/machine/index.ts"
import { Credentials } from "../../core/services/accounts.ts"
import { MachineStore } from "../../core/services/store.ts"
import { redirectFetch } from "./fixtures/redirect.ts"
import { layerCredentials } from "./store.ts"
import { tryAccount } from "./try.ts"

const row = (more: object) => ({ id: "a-provider", reached_by: { adapter: "pi-ai", provider: "openai" }, sign_in: "key", renew_minutes: null, spent: { codes: ["insufficient_quota"], ask_again_minutes: 60 }, prices: { "gpt-6.2-sol": { input: 2, output: 10 }, "gpt-6-astra": { input: 10, output: 50 } }, ...more }) as unknown as Provider
const account = { id: "key-1", provider: "a-provider", key: "file:a-key", monthly_usd: 5 } as Account

const answerTo = Effect.fnUntraced(function*(step: Step | ((request: ModelRequest) => Step), provider = row({}), model?: string) {
  const server = yield* makeModelServer({ sessions: [{ name: "try", match: () => true, turns: typeof step === "function" ? step : () => step }] })
  yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
  yield* (yield* Credentials).keep(account, { secret: Redacted.make("a-made-up-key"), renew_at: null })
  const answer = yield* tryAccount(account, provider, model)
  const month = yield* (yield* MachineStore).row("account_window", monthRow(account.id))
  return { answer, requests: server.requests, spent: month?.amount }
}, Effect.scoped, Effect.provide(layerCredentials.pipe(Layer.provideMerge(layerMachine()))))

describe("one short request", () => {
  it.live("an account that answers is open, and little is asked of it", () =>
    Effect.gen(function*() {
      const { answer, requests } = yield* answerTo(say("ready"))
      assert.strictEqual(answer._tag, "Open")
      assert.lengthOf(requests, 1)
      assert.strictEqual(requests[0]!.credential, "a-made-up-key")
      assert.isBelow(requests[0]!.body.length, 1000)
    }))

  it.live("the caller may name a model that the account serves", () =>
    Effect.gen(function*() {
      const { requests } = yield* answerTo(say("ready"), row({ reached_by: { adapter: "pi-ai", provider: "anthropic" }, prices: { "claude-haiku-5-5": { input: 0.5, output: 2.5 }, "claude-sonnet-5-6": { input: 2, output: 10 } } }), "claude-sonnet-5-6")
      assert.strictEqual(requests[0]!.model, "claude-sonnet-5-6")
    }))

  it.live("with a limit it asks the cheapest model with a price in the row, and what it costs is of the month", () =>
    Effect.gen(function*() {
      const usage = { input: 1_000_000, cached: 0, written: 0, output: 1_000_000 }
      const cheap = yield* answerTo(say("ready", { usage }))
      assert.strictEqual(cheap.requests[0]!.model, "gpt-6.2-sol")
      assert.approximately(cheap.spent!, 12, 1e-9)
      // One that is not in the row would not be counted, and it is not asked
      const other = yield* answerTo(say("ready", { usage }), row({}), "gpt-6-luna")
      assert.strictEqual(other.requests[0]!.model, "gpt-6.2-sol")
      const failed = yield* Effect.flip(answerTo(say("ready"), row({ prices: { "nobody-has-it": { input: 1, output: 1 } } })))
      assert.include(failed.message, "the monthly limit of key-1 could not be held")
      assert.strictEqual((yield* Effect.flip(answerTo(say("ready"), row({ prices: null }))))._tag, "Unavailable")
    }))

  it.live("a model that it does not serve says nothing of the account: the next one is asked, and only a few of them", () =>
    Effect.gen(function*() {
      const closed = serverFailed({ status: 404, code: "model_not_found", message: "The model does not exist or you do not have access to it." })
      const other = yield* answerTo(({ model }) => model === "gpt-6.2-sol" ? closed : say("ready"))
      assert.deepStrictEqual(other.requests.map(({ model }) => model), ["gpt-6.2-sol", "gpt-6-astra"])
      assert.deepStrictEqual(other.answer, { _tag: "Open", model: "gpt-6-astra" })
      const all = Object.fromEntries(["gpt-6-luna", "gpt-6-sol", "gpt-6.1-sol", "gpt-6.1-terra", "gpt-6.2-sol", "gpt-6-astra"].map((id) => [id, { input: 1, output: 1 }]))
      const none = yield* answerTo(closed, row({ prices: all }))
      assert.lengthOf(none.requests, 4)
      assert.strictEqual(none.answer._tag, "Unknown")
    }))

  it.live("the one that each key of providers.yaml asks has a price", () =>
    Effect.gen(function*() {
      const text = readFileSync(join(import.meta.dirname, "../../../providers.yaml"), "utf8")
      const { providers } = yield* Effect.flatMap(Effect.fromResult(parseYaml(text)), Schema.decodeUnknownEffect(Providers))
      for (const provider of yield* Effect.forEach(providers.filter(({ sign_in }) => sign_in === "key"), withPrices)) {
        // Each one has its own form, and here only the model matters: in the body, or in the address
        const asked: Array<string> = []
        const server = createServer(async (request, response) => {
          let body = ""
          for await (const piece of request) body += piece
          asked.push((JSON.parse(body) as { model?: string }).model ?? /models\/([^:]+):/.exec(request.url!)![1]!)
          response.writeHead(400).end("{}")
        })
        yield* Effect.acquireRelease(Effect.promise(() => new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))), () => Effect.promise(() => new Promise((resolve) => server.close(resolve))))
        yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: `http://127.0.0.1:${(server.address() as AddressInfo).port}` })), (restore) => Effect.sync(restore))
        yield* (yield* Credentials).keep(account, { secret: Redacted.make("a-made-up-key"), renew_at: null })
        yield* tryAccount(account, provider)
        assert.lengthOf(asked, 1, provider.id)
        assert.property(provider.prices, asked[0]!, provider.id)
      }
    }).pipe(Effect.scoped, Effect.provide(layerCredentials.pipe(Layer.provideMerge(layerMachine())))))

  it.live("it is spent by the code of its provider, and by none when the row has none", () =>
    Effect.gen(function*() {
      assert.deepInclude((yield* answerTo(quotaEnded())).answer, { _tag: "Spent", code: "insufficient_quota" })
      const ofPlan = row({ spent: { codes: ["subscription_sharing_usage_limit_exceeded"], ask_again_minutes: 30 } })
      const limit = quotaEnded({ code: "subscription_sharing_usage_limit_exceeded", message: "You have hit your usage limit" })
      assert.deepInclude((yield* answerTo(limit, ofPlan)).answer, { _tag: "Spent", code: "subscription_sharing_usage_limit_exceeded" })
      assert.deepInclude((yield* answerTo(quotaEnded(), row({ spent: { codes: null, ask_again_minutes: 60 } }))).answer, { _tag: "Spent", code: null })
    }))

  it.live("asked to go slower is open, not signed in is said, and a fault says nothing of the account", () =>
    Effect.gen(function*() {
      assert.strictEqual((yield* answerTo(slowDown())).answer._tag, "Open")
      const out = (yield* answerTo(badSignIn({ message: "a-made-up-key is not valid" }))).answer
      assert.strictEqual(out._tag, "SignedOut")
      assert.notInclude(JSON.stringify(out), "a-made-up-key")
      assert.strictEqual((yield* answerTo(serverFailed())).answer._tag, "Unknown")
    }))

  it.live("a sign-in is refused when its provider says that it is over", () =>
    Effect.gen(function*() {
      const plan = { id: "plan-1", provider: "a-provider" } as Account
      const server = yield* makeModelServer({ sessions: [{ name: "try", match: () => true, turns: () => badSignIn() }] })
      yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
      const credentials = yield* Credentials
      const secret = Redacted.make(JSON.stringify({ type: "oauth", access: "access-1", refresh: "refresh-1", expires: 1 }))
      yield* credentials.keep(plan, { secret, renew_at: Time.make("2099-01-01T00:00:00.000Z") })
      assert.strictEqual((yield* tryAccount(plan, row({ sign_in: "browser" })))._tag, "SignedOut")
      // The next one that needs it renews it first
      let renewed = false
      yield* credentials.current(plan, (old) => Effect.sync(() => {
        renewed = true
        return old
      }))
      assert.isTrue(renewed)
    }).pipe(Effect.scoped, Effect.provide(layerCredentials.pipe(Layer.provideMerge(layerMachine())))))
})
