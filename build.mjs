// Makes `dist/`: one file for each program with shared parts, `mstack.mjs` that runs them, and the bundle of dsh.
//   node build.mjs          what is there
//   node build.mjs --all    fails if a contract has no program module. For a release
import { build } from "esbuild"
import { chmodSync, cpSync, existsSync, globSync, rmSync, writeFileSync } from "node:fs"
import { dirname, extname, join, relative, resolve } from "node:path"
import { fileURLToPath } from "node:url"
import { pathOf, wholeNames } from "./src/programs/index.ts"

const root = dirname(fileURLToPath(import.meta.url))
const src = join(root, "src")
const dist = resolve(root, process.env["MSTACK_DIST"] || "dist")
if (!relative(dist, src).startsWith("..") || !relative(src, dist).startsWith("..")) throw new Error(`${dist} holds the sources, and the build empties it`)

/** @param {string} pattern @returns {Array<string>} */
const modules = (pattern) =>
  globSync(pattern, { cwd: src }).filter((file) => !/(\.test\.ts|\.d\.ts)$/.test(file)).sort()

const programs = []
const missing = []
for (const name of wholeNames) {
  const file = `${pathOf(name)}.ts`
  if (existsSync(join(src, file))) programs.push(file)
  else missing.push(name)
}
/** The ones whose files are found by their name, with `modulesIn`: an index or a test of theirs is not one. */
const folders = ["core/duties", "core/stages", "dsh/supervisor/fibers", "dsh/accounts/left"]
/**
 * The pieces that others load by name, for the layers of their services. Today only core/state is here. core/records,
 * core/tree, core/stages and the others join when their piece does, with no change here: one that is not there is left out.
 */
const services = ["state", "records", "tree", "stages", "duties", "guidance", "admission", "workspaces", "accounts"].flatMap((piece) => modules(`core/${piece}/index.ts`))
const lazy = [
  ...services,
  ...folders.flatMap((folder) => modules(`${folder}/*.ts`)).filter((file) => !file.endsWith("index.ts")),
  ...programs,
  ...modules("owner-text/*/*.ts").filter((file) => !file.endsWith("index.ts")),
  ...modules("remote/index.ts"),
  ...modules("core/state/call-log.ts")
]

if (process.argv.includes("--all")) {
  if (missing.length > 0) console.error(`these programs have no module in src/programs: ${missing.join(", ")}`)
  // Without it a program runs, and its result is not kept for who asks twice
  const callLog = "core/state/call-log.ts"
  if (!lazy.includes(callLog)) console.error(`there is no src/${callLog}`)
  if (missing.length > 0 || !lazy.includes(callLog)) process.exit(1)
}

/** Another `src/modules.ts`, that knows only the files that are here now. */
/** @type {import("esbuild").Plugin} */
const lazyModules = {
  name: "lazy-modules",
  setup: ({ onLoad }) => {
    onLoad({ filter: /[\\/]src[\\/]modules\.ts$/ }, () => ({
      resolveDir: src,
      contents: `const files = {\n${
        lazy.map((file) => `  ${JSON.stringify(file.slice(0, -extname(file).length))}: () => import(${JSON.stringify(`./${file}`)})`).join(",\n")
      }\n}
export const importModule = (path) => Object.hasOwn(files, path) ? files[path]() : undefined
export const modulesIn = async (folder, names) => Object.fromEntries(await Promise.all(Object.keys(files)
  .filter((path) => path.slice(0, path.lastIndexOf("/")) === folder)
  .map((path) => path.slice(folder.length + 1))
  .filter((name) => name !== "index")
  .filter((name) => names?.includes(name) ?? true)
  .map(async (name) => [name, await files[folder + "/" + name]()])))\n`
    }))
  }
}

/** The path in `dist` of each file of `src`. @type {Record<string, string>} */
const entries = Object.fromEntries(programs.map((file) => [relative("programs", file).slice(0, -3), join(src, file)]))
entries["mstack"] = join(src, "main.ts")
// The notifier, the plugins of dsh and whatever else runs by itself is a program, except what dsh loads
if (existsSync(join(src, "dsh", "index.ts"))) entries["dsh/index"] = join(src, "dsh", "index.ts")
// The profile loads each one before any other plugin: src/dsh/isolation/rows.ts
for (const name of ["sandbox", "files", "programs", "search"]) {
  const file = join(src, "dsh", "isolation", `${name}.ts`)
  if (existsSync(file)) entries[`dsh/isolation/${name}`] = file
}
// Each one is started by itself, as a server of dsh's MCP client: src/dsh/roles/mcp
for (const name of ["browser", "simulator", "only-reads", "with-key"]) {
  const file = join(src, "dsh", "roles", "mcp", `${name}.ts`)
  if (existsSync(file)) entries[`dsh/servers/${name}`] = file
}

rmSync(dist, { recursive: true, force: true })
await build({
  absWorkingDir: root,
  entryPoints: entries,
  outdir: dist,
  bundle: true,
  splitting: true,
  chunkNames: "parts/[name]-[hash]",
  minify: true,
  sourcemap: true,
  sourcesContent: false,
  platform: "node",
  format: "esm",
  target: "node24",
  outExtension: { ".js": ".mjs" },
  legalComments: "none",
  // Bundle the Markdown converter. The rest of dsh, its library of models and the bus are installed beside mstack.
  alias: { "@deepseek-ai/dsh-session-log-export": fileURLToPath(import.meta.resolve("@deepseek-ai/dsh-session-log-export")) },
  external: ["@deepseek-ai/*", "@earendil-works/*", "@vercel/board", "@vercel/board/*"],
  // A CommonJS dependency that is bundled may call `require`
  banner: { js: `import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);` },
  plugins: [lazyModules],
  logLevel: "warning"
})
chmodSync(join(dist, "mstack.mjs"), 0o755)

// The places of a failure are only of these files: src/core/program/failure.ts
writeFileSync(join(dist, "files.json"), JSON.stringify(globSync("**/*.mjs", { cwd: dist }).sort()))

for (const name of ["guidance", "providers.yaml", "settings.yaml"]) {
  if (existsSync(join(root, name))) cpSync(join(root, name), join(dist, name), { recursive: true })
}
// What the owner copies to his repository, beside the page that says where: guidance/templates/release-workflow.md
cpSync(join(src, "core", "releases", "release-verify.mjs"), join(dist, "guidance", "templates", "release-verify.mjs"), { recursive: true })
// What the bundle of dsh has besides code: its profile, its presets
for (const file of globSync("dsh/**/*.{yaml,yml,json,md}", { cwd: src })) cpSync(join(src, file), join(dist, file), { recursive: true })
