import { Effect } from "effect"
import { dirname, join } from "node:path"
import { pathToFileURL } from "node:url"
import { assetPath } from "../../core/program/assets.ts"
import { version } from "../../core/program/version.ts"
import { printYaml } from "../../core/schema/codec.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import { Files } from "../../core/services/platform.ts"
import { keyNameOf, routesOf, windowsOf } from "../accounts/routes.ts"
import type { OwnServer, Route } from "../accounts/routes.ts"
import { isolationRows } from "../isolation/rows.ts"
import { readPresets, stretchesOf } from "./presets.ts"

/** The name of the profile, of the plugin and of its row. */
export const profileName = "mstack"

/**
 * The package with the plugins, inside the profile. dsh looks for a package first from where it is installed and only then
 * in the profile, so it cannot have the name of mstack's own: with `npm install -g` dsh finds that one, that is no bundle.
 */
export const bundleName = "mstack-in-dsh"

/** What the plugin is told when dsh loads it. */
export interface PluginConfig {
  readonly project: string
  /** The project's folder. */
  readonly folder: string
  readonly mstackHome: string
}

export interface Profile {
  readonly dshHome: string
  /** The file with the plugins: `dist/dsh/index.mjs`. Beside it is `isolation/`, with the four that close the secrets. */
  readonly plugin: string
  readonly config: PluginConfig
  /** `Accounts.providers`. No account is named here: each session has its own, and it can change while dsh runs. */
  readonly providers: ReadonlyArray<Provider>
  /** Servers that dsh does not know, by the name that `reached_by` has. */
  readonly own?: Readonly<Record<string, OwnServer>>
}

/** The plugins of mstack besides the one of its name, as its file calls them. The rows of the presets name the last one. */
const others = ["accounts", "shell", "search", "guides"] as const

const providerRow = ({ name, own }: Route) => ({
  apiKeyEnv: keyNameOf(name),
  ...(own === undefined ? {} : {
    api: own.api,
    baseURL: own.baseURL,
    models: own.models.map(({ contextWindow, efforts, id, maxTokens }) => ({
      id,
      contextWindow,
      maxTokens,
      input: ["text"],
      reasoningEfforts: Object.fromEntries(efforts.map((effort) => [effort, effort]))
    }))
  })
})

/** The two adapters of dsh. */
const modelRows = (routes: ReadonlyArray<Route>) => {
  const [inDsh] = routes.filter(({ adapter }) => adapter === "dsh")
  const inPi = routes.filter(({ adapter }) => adapter === "pi-ai")
  return [
    { id: "llm-pi-ai", config: { providers: Object.fromEntries(inPi.map((route) => [route.name, providerRow(route)])) } },
    inDsh === undefined ? { id: "llm-deepseek", disabled: true } : { id: "llm-deepseek", config: { apiKeyEnv: keyNameOf(inDsh.name) } }
  ]
}

/** Writes `$DSH_HOME/profiles/mstack`, whole, each time that dsh is going to start. */
export const writeProfile = Effect.fnUntraced(function*({ config, dshHome, own, plugin, providers }: Profile) {
  const files = yield* Files
  const profile = join(dshHome, "profiles", profileName)
  const bundle = join(profile, "node_modules", bundleName)
  const put = (folder: string, name: string, content: string) => files.write(join(folder, name), content)
  const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`

  const base = yield* files.read(join(assetPath("dsh/profile"), "base.yml"))
  const routes = yield* routesOf(providers, own)
  const presets = [{ insert: yield* readPresets(yield* windowsOf(routes), stretchesOf(providers), config) }]

  yield* put(profile, "package.json", json({
    name: `dsh-profile-${profileName}`,
    private: true,
    dependencies: { [bundleName]: version },
    dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", bundleName] } }
  }))
  yield* put(profile, "cordis.yml", "[]\n")
  yield* put(profile, "cordis.patch.yml", base + printYaml([...isolationRows(join(dirname(plugin), "isolation")), ...modelRows(routes), ...presets]))

  // It only names the real file, so that dsh and the plugins find the same copy of dsh's packages
  const real = JSON.stringify(pathToFileURL(plugin).href)
  yield* put(bundle, "package.json", json({
    name: bundleName,
    version,
    type: "module",
    exports: {
      ".": "./index.mjs",
      ...Object.fromEntries(others.map((name) => [`./${name}`, `./${name}.mjs`])),
      "./package.json": "./package.json"
    },
    dsh: { bundle: { patch: "./cordis.patch.yml" } }
  }))
  yield* put(bundle, "index.mjs", `export { apply, inject, name } from ${real}\n`)
  yield* Effect.forEach(others, (name) => put(bundle, `${name}.mjs`, `export { ${name} as default } from ${real}\n`))
  yield* put(bundle, "cordis.patch.yml", printYaml([{
    insert: [
      { id: "mstack-accounts", name: `${bundleName}/accounts`, config: { mstackHome: config.mstackHome } },
      { id: "mstack-shell", name: `${bundleName}/shell`, config: { timeoutMs: 60_000 } },
      { id: "mstack-web-search", name: `${bundleName}/search` },
      { id: profileName, name: bundleName, config }
    ]
  }]))
  return profile
})
