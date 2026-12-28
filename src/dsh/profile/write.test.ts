import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { providers as someProviders } from "../../core/records/fixtures/machine.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import { Providers } from "../../core/schema/machine/index.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import { decodeWith } from "../../core/schema/codec.ts"
import { Files } from "../../core/services/platform.ts"
import { layerSystem } from "../../platform/layer.ts"
import { searchName } from "../accounts/search.ts"
import { inject } from "../roles/dsh.ts"
import { dshCommand } from "./start.ts"
import { bundleName, writeProfile } from "./write.ts"

interface Row {
  readonly id?: string
  readonly name?: string
  readonly disabled?: boolean
  readonly insert?: ReadonlyArray<Row>
  readonly config?: Readonly<Record<string, unknown>>
}
interface PresetRow extends Row {
  readonly config: { readonly id: string; readonly plugins: ReadonlyArray<Row> }
}

const [some] = someProviders.providers
const reachedBy = (id: string, adapter: string, provider: string) => ({ ...some, id, reached_by: { adapter, provider } })

/** What is written for a computer with these providers. */
const written = Effect.fnUntraced(function*(...providers: ReadonlyArray<ReturnType<typeof reachedBy>>) {
  const files = yield* Files
  const dshHome = yield* files.temporaryFolder("profile-")
  const decoded = yield* Effect.fromResult(decodeWith(Providers, "test")({ format: "2.0", providers }))
  const profile = yield* writeProfile({
    dshHome,
    plugin: "/a/plugin.mjs",
    config: { project: "facturas", folder: "/a/project", mstackHome: "/a/home/.mstack" },
    providers: decoded.providers as ReadonlyArray<Provider>,
    own: { made: { api: "openai-responses", baseURL: "https://models.example/v1", models: [{ id: "small", contextWindow: 100_000, maxTokens: 8000, efforts: ["low"] }] } }
  })
  const rows = (yield* Effect.fromResult(parseYaml(yield* files.read(join(profile, "cordis.patch.yml"))))) as ReadonlyArray<Row>
  const added = rows.flatMap(({ insert }) => insert ?? [])
  return {
    profile,
    rows,
    row: (id: string) => rows.find((one) => one.id === id),
    presets: added.filter(({ name }) => name === "@deepseek-ai/dsh-agent-preset") as unknown as ReadonlyArray<PresetRow>
  }
})

const toolsOf = ({ config: { plugins } }: PresetRow) => plugins.map(({ id }) => id).filter((id) => id !== "compaction")

it.live("each way to a model is there once, with a name for its key and no key", () =>
  Effect.gen(function*() {
    const { row, rows } = yield* written(
      reachedBy("a-plan", "pi-ai", "openai"),
      reachedBy("a-key", "pi-ai", "openai"),
      reachedBy("in-dsh", "dsh", "deepseek"),
      reachedBy("by-hand", "pi-ai", "made"),
      reachedBy("nobody", "pi-ai", "a-name-that-nobody-has")
    )
    const ids = rows.flatMap(({ id }) => id ?? [])
    expect(new Set(ids).size).toBe(ids.length)
    expect(row("llm-pi-ai")?.config).toEqual({
      providers: {
        openai: { apiKeyEnv: "MSTACK_ACCOUNT_OF_OPENAI" },
        made: expect.objectContaining({ apiKeyEnv: "MSTACK_ACCOUNT_OF_MADE", baseURL: "https://models.example/v1" })
      }
    })
    expect(row("llm-deepseek")).toEqual({ id: "llm-deepseek", config: { apiKeyEnv: "MSTACK_ACCOUNT_OF_DEEPSEEK_OFFICIAL" } })
    expect(row("credentials")?.disabled).toBe(true)
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("the pieces that close the secrets are in the place of the ones of dsh, from beside the plugin", () =>
  Effect.gen(function*() {
    const { row, rows } = yield* written(reachedBy("a-key", "pi-ai", "openai"))
    for (const id of ["sandbox", "fs-sandbox", "subprocess"]) expect(row(id)).toEqual({ id, disabled: true })
    const added = rows.flatMap(({ insert }) => insert ?? [])
    for (const name of ["sandbox", "files", "programs", "search"]) expect(added.map(({ name }) => name)).toContain(`/a/isolation/${name}.mjs`)
    // Nobody else puts one of them, and there is no mode without a sandbox: in `danger-full-access` dsh asks for none
    const others = added.filter(({ name }) => /dsh-(sandbox|fs|subprocess)(-|$)/.test(name ?? ""))
    expect(others).toEqual([])
    expect(row("permission")?.config).toEqual({ presets: { "workspace-write": { sandbox: "workspace-write", approval: "never" } } })
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("each piece that mstack adds has an id of its own, and the search is the one of mstack", () =>
  Effect.gen(function*() {
    const { profile, row, rows } = yield* written(reachedBy("a-key", "pi-ai", "openai"))
    const bundle = yield* Effect.flatMap((yield* Files).read(join(profile, "node_modules/mstack-in-dsh/cordis.patch.yml")), (text) => Effect.fromResult(parseYaml(text)))
    const ids = [...rows, ...bundle as ReadonlyArray<Row>].flatMap(({ insert }) => insert ?? []).map(({ id }) => id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(row("web")?.config).toEqual({ searchProvider: searchName, fetchProvider: "http" })
    for (const id of ["web-search-deepseek", "web-deepseek-api"]) expect(row(id)?.disabled).toBe(true)
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("dsh lets mstack have more jobs than admission allows, and the plugin waits for the goals", () =>
  Effect.gen(function*() {
    const { row } = yield* written(reachedBy("a-key", "pi-ai", "openai"))
    expect(row("jobs")?.config).toEqual({ maxConcurrentJobsPerOwner: 1000 })
    expect(inject).toContain("goals")
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("each role has one preset for each size of window, and its scouts have the same one", () =>
  Effect.gen(function*() {
    const { presets, row } = yield* written(reachedBy("by-hand", "pi-ai", "made"), reachedBy("other", "pi-ai", "anthropic"))
    expect(row("llm-deepseek")?.disabled).toBe(true)
    const ids = presets.map(({ config }) => config.id)
    for (const role of ["general-cto", "infrastructure-cto", "line-cto", "writer", "reviewer", "scout"]) {
      expect(ids.filter((id) => id.startsWith(`${role}-`) && /-\d+$/.test(id))).toEqual([`${role}-100000`, `${role}-200000`, `${role}-1000000`])
    }
    expect(ids).toContain("none")
    const configOf = (id: string, row: string) => {
      const all = presets.find(({ config }) => config.id === id)!.config.plugins
      const inside = all.flatMap((one) => Array.isArray(one.config) ? one.config as ReadonlyArray<Row> : [])
      return [...all, ...inside].find((one) => one.id === row)?.config
    }
    expect(configOf("writer-200000", "tool-subagent")).toMatchObject({ agentPreset: "scout-200000", maxDepth: 1 })
    // dsh refuses more than the whole window
    expect(configOf("writer-100000", "compaction-basic")).toEqual({ thresholdRatio: 1, headroomTokens: 16_000, retainTokens: 8_000 })
    expect(configOf("writer-200000", "compaction-basic")).toMatchObject({ thresholdRatio: 0.6 })
    expect(configOf("reviewer-200000", "compaction-basic")).toMatchObject({ thresholdRatio: 0.75 })
    expect(configOf("reviewer-200000", "guides")).toEqual({
      role: "reviewer",
      place: { project: "facturas", folder: "/a/project", mstackHome: "/a/home/.mstack" }
    })
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("a scout only reads, and nobody has goals, plans, schedules or plugins", () =>
  Effect.gen(function*() {
    const { presets } = yield* written(reachedBy("by-hand", "pi-ai", "made"))
    const of = (role: string) => presets.find(({ config }) => config.id === `${role}-100000`)!
    expect(toolsOf(of("scout"))).toEqual(["tool-fs", "tool-fs-search", "tool-web"])
    expect(of("scout").config.plugins[0]?.config).toEqual({ write: false, edit: false, applyPatch: false })
    const whole = ["tool-bash", "tool-jobs", "tool-fs", "tool-fs-search", "tool-skill", "tool-web"]
    for (const role of ["general-cto", "infrastructure-cto", "line-cto", "writer", "reviewer"]) expect(toolsOf(of(role))).toEqual([...whole, "tool-subagent", "guides"])
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it.live("what dsh loads has not the name of mstack's own package, that dsh would find first when it is installed", () =>
  Effect.gen(function*() {
    const { profile } = yield* written(reachedBy("a-key", "pi-ai", "openai"))
    const read = (...path: ReadonlyArray<string>) =>
      Effect.flatMap(Files, (files) => Effect.map(files.read(join(...path)), (text) => JSON.parse(text) as Record<string, any>))
    const own = yield* read(import.meta.dirname, "../../../package.json")
    expect(bundleName).not.toBe(own["name"])
    expect((yield* read(profile, "package.json"))["dsh"].profile.bundles).toEqual(["@deepseek-ai/dsh-base", bundleName])
    expect(yield* read(profile, "node_modules", bundleName, "package.json")).toMatchObject({ name: bundleName, dsh: { bundle: { patch: "./cordis.patch.yml" } } })
  }).pipe(Effect.scoped, Effect.provide(layerSystem)))

it("dsh starts from mstack's own folder, and nothing of the environment of who starts it goes with it", () => {
  const { args, env } = dshCommand({ dshHome: "/h", home: "/u", temporary: "/t", path: "/bin" })
  expect(args[0]).toMatch(/node_modules\/@deepseek-ai\/dsh\/lib\/bin\.js$/)
  expect(Object.keys(env).sort()).toEqual(["DSH_HOME", "DSH_TELEMETRY_DISABLED", "HOME", "PATH", "TMPDIR"])
})
