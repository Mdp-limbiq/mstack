import { Effect } from "effect"
import { build } from "esbuild"
import type { Plugin } from "esbuild"
import { globSync } from "node:fs"
import { join } from "node:path"

const root = join(import.meta.dirname, "../..")
const src = join(root, "src")

/** The files of a folder of `src` that is read by name, and an index or a test of it is not one. */
const filesIn = (folder: string) =>
  Object.fromEntries(
    globSync(`${folder}/*.ts`, { cwd: src })
      .filter((file) => !/(^|[\\/])index\.ts$|\.test\.ts$/.test(file))
      .map((file) => [file.slice(0, -3), join(src, file)])
  )
/** What else is loaded by its name while the plugin runs. */
const others = () => ({
  ...Object.fromEntries(globSync("core/*/index.ts", { cwd: src }).map((file) => [file.slice(0, -3), join(src, file)])),
  ...filesIn("core/stages"),
  ...filesIn("core/duties"),
  ...filesIn("dsh/accounts/left"),
  ...filesIn("programs"),
  ...filesIn("owner-text/es")
})

/** The fibers and the duties, as `build.mjs` puts them in: one file in the bundle cannot look at a folder. */
const byName = (files: Readonly<Record<string, string>>): Plugin => ({
  name: "by-name",
  setup: ({ onLoad }) => {
    onLoad({ filter: /[\\/]src[\\/]modules\.ts$/ }, () => ({
      resolveDir: src,
      contents: `const files = {${Object.entries(files).map(([path, file]) => `${JSON.stringify(path)}: () => import(${JSON.stringify(file)})`).join(",")}}
export const importModule = (path) => files[path]?.()
export const modulesIn = async (folder) => Object.fromEntries(await Promise.all(Object.entries(files)
  .filter(([path]) => path.slice(0, path.lastIndexOf("/")) === folder)
  .map(async ([path, load]) => [path.slice(folder.length + 1), await load()])))`
    }))
  }
})

/** The pieces that the profile loads from `isolation/`, beside the plugin: src/dsh/isolation/rows.ts. */
const isolation = Object.fromEntries(
  ["sandbox", "files", "programs", "search"].map((name) => [`isolation/${name}`, join(src, "dsh/isolation", `${name}.ts`)])
)

/**
 * The plugin of `test/path/plugin` in one file, with dsh outside, as in the build. `folder` has to be under this
 * repository, or node does not find dsh from there. `only` is a fiber that runs in the place of all of them, and `entry`
 * another file of that folder.
 */
export const bundlePlugin = Effect.fnUntraced(function*(folder: string, only?: string, entry = "index") {
  yield* Effect.promise(() =>
    build({
      absWorkingDir: root,
      entryPoints: { index: join(import.meta.dirname, `plugin/${entry}.ts`), ...isolation },
      outdir: folder,
      outExtension: { ".js": ".mjs" },
      bundle: true,
      platform: "node",
      format: "esm",
      target: "node24",
      external: ["@deepseek-ai/*"],
      sourcemap: "inline",
      sourcesContent: false,
      banner: { js: `import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);` },
      plugins: [byName({ ...others(), ...(only === undefined ? filesIn("dsh/supervisor/fibers") : { "dsh/supervisor/fibers/only": only }) })],
      logLevel: "warning"
    })
  )
  return join(folder, "index.mjs")
})
