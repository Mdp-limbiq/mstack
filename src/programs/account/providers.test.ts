import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { makeModelServer, say } from "../../../test/support/model-server/index.ts"
import { Home, layerMachine } from "../../core/accounts/fixtures/computer.ts"
import { layerAccounts } from "../../core/accounts/index.ts"
import type { Caller } from "../../core/program/caller.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import type { Providers } from "../../core/schema/machine/index.ts"
import { Files } from "../../core/services/platform.ts"
import { redirectFetch } from "../../dsh/accounts/fixtures/redirect.ts"
import { layerCredentials } from "../../dsh/accounts/store.ts"
import { act, actOnce, generalCto, read } from "../owner-side/fixtures/desk.ts"
import check from "./check.ts"
import list from "./list.ts"
import providers from "./providers.ts"
import { Credentials } from "../../core/services/accounts.ts"

const owner: Caller = { _tag: "Owner", inputIsTerminal: true }
const ours = parseYaml(readFileSync(join(import.meta.dirname, "../../../providers.yaml"), "utf8")) as unknown as { success: typeof Providers.Encoded }
const rows = ours.success.providers

const computer = (more: ReadonlyArray<typeof rows[number]> = []) =>
  layerAccounts.pipe(
    Layer.provideMerge(layerCredentials),
    Layer.provideMerge(layerMachine({
      providers: more as never,
      accounts: {
        accounts: [
          { id: "key-1", provider: "anthropic-key", key: "file:key-1", monthly_usd: 20 },
          { id: "key-2", provider: "deepseek-key", key: "file:key-2", monthly_usd: 20 },
          ...more.map(({ id }) => ({ id: "key-3", provider: id, key: "file:key-3", monthly_usd: 5 }))
        ],
        pools: { main: { account: "key-1", projects: "all" }, other: { account: "key-2", projects: ["otro"] }, ...(more.length > 0 && { third: { account: "key-3", projects: "all" as const } }) }
      }
    }))
  )

describe("account providers", () => {
  it.live("a role sees the row of each provider of its project, with the price of every model, and the owner sees all of them", () =>
    Effect.gen(function*() {
      const its = yield* act(providers, "only", {}, { caller: generalCto })
      expect(its.map(({ provider }) => provider)).toEqual(["anthropic-key"])
      expect(its[0]!["row"]).toEqual({ ...rows.find(({ id }) => id === "anthropic-key"), prices: expect.objectContaining({ "claude-haiku-4-5": expect.objectContaining({ input: 1, output: 5 }) }) })
      const all = yield* act(providers, "only", {}, { caller: owner })
      expect(all.map(({ provider }) => provider)).toEqual(rows.map(({ id }) => id))
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("the limits of compaction are the ones that follow from the price of its cache", () =>
    Effect.gen(function*() {
      const all = yield* act(providers, "only", {}, { caller: owner })
      const of = (id: string) => all.find(({ provider }) => provider === id)!["compact_at"] as Record<string, number>
      // Nobody knows what the cache of the plan costs
      expect(of("chatgpt-plan")).toMatchObject({ "general-cto": 120_000, "general-cto, between turns": 80_000, writer: 120_000, reviewer: 150_000 })
      expect(of("anthropic-key")).toMatchObject({ "general-cto": 130_000, "general-cto, between turns": 90_000, writer: 130_000, reviewer: 160_000 })
      expect(of("deepseek-key")).toMatchObject({ writer: 150_000, reviewer: 190_000 })
      const text = yield* read(providers, "only", {}, { caller: owner })
      expect(text).toContain("- id: anthropic-key")
      expect(text).toContain("reviewer: 160000")
      // One line for each model, and all of it is still YAML
      expect(text).toMatch(/^    "claude-haiku-5-5": \{"input":0\.1,.*"tiers":\[\{"over":100000,/m)
      const printed = (parseYaml(text) as unknown as { success: typeof rows }).success
      expect(printed.map(({ prices }) => prices)).toEqual(all.map(({ row }) => row["prices"]))
    }).pipe(Effect.scoped, Effect.provide(computer())))
})

describe("a provider that mstack does not bring", () => {
  // One that the library of models knows, and no row and no line of mstack
  const row = {
    ...rows.find(({ id }) => id === "openai-key")!,
    id: "another-key",
    reached_by: { adapter: "pi-ai" as const, provider: "xai" },
    search: false as const,
    prices: { "grok-4.5": { input: 3, output: 15 } }
  }

  it.live("is there with its row in the file of the owner, and with no code", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({ sessions: [{ name: "try", match: () => true, turns: () => say("ready") }] })
      yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
      yield* (yield* Credentials).keep({ id: "key-3", provider: "another-key", key: "file:key-3" } as never, { secret: Redacted.make("a-made-up-key"), renew_at: null })
      expect((yield* act(providers, "only", {}, { caller: generalCto })).map(({ provider }) => provider)).toEqual(["anthropic-key", "another-key"])
      expect((yield* act(list, "only", {}, { caller: generalCto })).find(({ pool }) => pool === "third")).toMatchObject({ account: "key-3", provider: "another-key", models: expect.arrayContaining(["grok-4.5"]) })
      expect(yield* actOnce(check, "only", { account: "key-3" }, { caller: owner })).toMatchObject({ account: "key-3" })
      expect(server.requests.map(({ credential }) => credential)).toEqual(["a-made-up-key"])
    }).pipe(Effect.scoped, Effect.provide(computer([row]))))
})
