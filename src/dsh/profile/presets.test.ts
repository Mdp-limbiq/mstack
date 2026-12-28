import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { parseYaml } from "../../core/schema/codec.ts"
import { Providers } from "../../core/schema/machine/index.ts"
import { decodeWith } from "../../core/schema/codec.ts"
import { Files } from "../../core/services/platform.ts"
import { assetPath } from "../../core/program/assets.ts"
import { layerSystem } from "../../platform/layer.ts"
import { routesOf, windowsOf } from "../accounts/routes.ts"
import { stretchOf } from "../../core/accounts/compaction.ts"
import { answerIn, limitIn, presetName, readPresets, stretchesOf } from "./presets.ts"

interface Limit {
  readonly thresholdRatio: number
  readonly headroomTokens: number
  readonly retainTokens: number
}

/** The tokens at which dsh makes a conversation short, with its own rule: `resolveCompactSpec`. */
const limitOf = ({ headroomTokens, thresholdRatio }: Limit, window: number) =>
  Math.floor(Math.min(window * thresholdRatio, window - answerIn(undefined) - headroomTokens))

it.live("with the providers of mstack, each conversation is made short at the tokens of its role, or before its window ends", () =>
  Effect.gen(function*() {
    const files = yield* Files
    const { providers } = yield* Effect.fromResult(decodeWith(Providers, "providers.yaml")(yield* Effect.fromResult(parseYaml(yield* files.read(assetPath("providers.yaml"))))))
    const routes = yield* routesOf(providers)
    expect(routes.map(({ name }) => name).sort()).toEqual(["anthropic", "deepseek-official", "google", "openai"])
    const windows = yield* windowsOf(routes)
    expect(windows[0]).toBeGreaterThan(100_000)
    const presets = yield* readPresets(windows, stretchesOf(providers))
    const at = (role: string, window: number, stretch: number) => {
      const row = presets.find(({ config }) => config.id === presetName(role, window, stretch))!
      const group = row.config.plugins.find((one) => one["id"] === "compaction") as unknown as { config: ReadonlyArray<{ config: Limit }> }
      return { limit: limitOf(group.config[0]!.config, window), ...group.config[0]!.config }
    }
    for (const window of windows) {
      for (const [role, tokens] of [["writer", 120_000], ["reviewer", 150_000], ["researcher", 150_000], ["architect", 150_000], ["documenter", 150_000], ["operator", 150_000], ["product", 150_000]] as const) {
        const { limit, retainTokens } = at(role, window, 100)
        expect(limit).toBe(Math.min(tokens, window - 48_000))
        expect(limit).toBeGreaterThan(retainTokens)
        // What `account providers` says is what dsh does
        for (const { cache } of providers) expect(at(role, window, stretchOf(cache)).limit).toBe(limitIn(tokens, window, stretchOf(cache)))
      }
    }
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("each role of the team has a preset with its guides, and only the ones that look outside have the web and a scout", () =>
  Effect.gen(function*() {
    const presets = (yield* readPresets([200_000], [100])).map(({ config }) => config)
    const pluginsOf = (role: string) => presets.find(({ id }) => id === `${role}-200000`)?.plugins ?? []
    for (const role of ["researcher", "architect", "documenter", "product"]) {
      expect(pluginsOf(role).find(({ id }) => id === "guides")).toMatchObject({ name: "mstack-in-dsh/guides", config: { role } })
    }
    const outside = (role: string) => pluginsOf(role).map(({ id }) => id).filter((id) => id === "tool-web" || id === "tool-subagent")
    expect(outside("researcher")).toEqual(["tool-web", "tool-subagent"])
    expect(outside("architect")).toEqual(["tool-web", "tool-subagent"])
    expect(outside("product")).toEqual(["tool-web", "tool-subagent"])
    expect(outside("documenter")).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))
