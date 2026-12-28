import { Effect, Schema } from "effect"
import { join } from "node:path"
import { compactAt, stretchOf } from "../../core/accounts/compaction.ts"
import { assetPath } from "../../core/program/assets.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files } from "../../core/services/platform.ts"
import type { PluginConfig } from "./write.ts"

// Each file of `presets/` is one preset, so another role is another file. dsh takes a part of the window as the limit of a
// conversation, and mstack says it in tokens: so there is one of each for each size of window. And for each price of the
// cache, that changes the best length: src/core/accounts/compaction.ts.

const Row = Schema.Record(Schema.String, Schema.Json)
const PresetFile = Schema.Struct({
  id: Schema.String,
  /** The tokens at which its conversation is made short inside a turn. Left out: it has no conversation. */
  compact_at: Schema.optionalKey(Schema.Int),
  plugins: Schema.Array(Row)
})
export type PresetFile = typeof PresetFile.Type
type Row = typeof Row.Type

const readFile = Schema.decodeUnknownEffect(PresetFile)

/** What dsh keeps free for the next message and for what the model writes, and what stays as it was after a compaction. */
const headroomTokens = 16_000
const retainTokens = 8_000
/** The most that an answer of a role has. dsh takes it from the window too. */
const longestAnswer = 32_000
export const answerIn = (maxTokens: number | undefined) => Math.min(maxTokens ?? longestAnswer, longestAnswer)

/** The usual one is always there. */
export const stretchesOf = (providers: ReadonlyArray<Pick<Provider, "cache">>) => [...new Set([100, ...providers.map(({ cache }) => stretchOf(cache))])]

/** `stretch` is the one of the provider's cache, and 100 is the usual one. */
export const presetName = (role: string, window: number, stretch: number) => `${role}-${window}${stretch === 100 ? "" : `-x${stretch}`}`

/** The tokens at which dsh makes a conversation short: the ones of its role, or what fits in the window. */
export const limitIn = (tokens: number, window: number, stretch: number) =>
  Math.min(compactAt(tokens, stretch), window - longestAnswer - headroomTokens)

const compactionRow = (compactAt: number, window: number) => ({
  id: "compaction",
  name: "cordis:group",
  group: true,
  isolate: { compaction: true },
  config: [{
    id: "compaction-basic",
    name: "@deepseek-ai/dsh-compaction-basic",
    config: { thresholdRatio: Math.min(1, compactAt / window), headroomTokens, retainTokens }
  }]
})

/** A child has the same model as who started it, and so the same window. */
const withItsWindow = (row: Row, window: number, stretch: number): Row => {
  const { config } = row
  if (typeof config !== "object" || config === null || !("agentPreset" in config)) return row
  return { ...row, config: { ...config, agentPreset: presetName(String(config["agentPreset"]), window, stretch) } }
}

const presetsOf = ({ compact_at, id, plugins }: PresetFile, windows: ReadonlyArray<number>, stretches: ReadonlyArray<number>) =>
  compact_at === undefined
    ? [{ id, plugins }]
    : stretches.flatMap((stretch) =>
      windows.map((window) => ({
        id: presetName(id, window, stretch),
        plugins: [...plugins.map((row) => withItsWindow(row, window, stretch)), compactionRow(compactAt(compact_at, stretch), window)]
      }))
    )

export const readPresetFiles = Effect.gen(function*() {
  const files = yield* Files
  const folder = join(assetPath("dsh/profile"), "presets")
  const names = (yield* files.list(folder)).filter((name) => name.endsWith(".yml")).sort()
  return yield* Effect.forEach(names, (name) =>
    Effect.flatMap(files.read(join(folder, name)), (text) => Effect.fromResult(parseYaml(text))).pipe(
      Effect.flatMap(readFile),
      Effect.mapError((error) => new Unavailable({ needs: join(folder, name), says: String(error) }))
    ))
})

/** The rows of dsh's profile that make them. */
export const readPresets = Effect.fnUntraced(function*(windows: ReadonlyArray<number>, stretches: ReadonlyArray<number>, place?: PluginConfig) {
  const presets = yield* readPresetFiles
  const withPlace = (row: Row): Row => row["id"] === "guides" && place !== undefined
    ? { ...row, config: { ...row["config"] as Row, place: { ...place } } }
    : row
  return presets.flatMap((preset) => presetsOf(preset, windows, stretches)).map((config) => ({
    id: `preset-${config.id}`,
    name: "@deepseek-ai/dsh-agent-preset",
    config: { ...config, plugins: config.plugins.map(withPlace) }
  }))
})
