import { expect, it } from "@effect/vitest"
import { Effect, Fiber, Stream } from "effect"
import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { execFileSync } from "node:child_process"
import { afterAll, beforeAll } from "vitest"
import { callerVariable } from "../../src/core/program/caller.ts"
import { readYamlFile, yamlFiles } from "../../src/core/schema/machine/index.ts"
import { Processes } from "../../src/core/services/platform.ts"
import { Store } from "../../src/core/services/store.ts"
import { writeProfile } from "../../src/dsh/profile/write.ts"
import { logOf } from "../../src/dsh/supervisor/outside/one-life.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { processTable } from "../../src/platform/process-table.ts"
import { layerStoresOf } from "../path/layer.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"

// `supervise` as it is built, from a shell, with the real dsh, the providers of mstack and no account. Nobody owes
// anything, so no session opens and no model is asked.

const repo = join(import.meta.dirname, "../..")
let root: string
const installed = () => join(root, "node_modules/mstack")
const standalone = () => join(root, "product")
const executable = (product: string) => join(product, "dist/mstack.mjs")
const dshAnchor = (product: string) => realpathSync(createRequire(executable(product)).resolve("@deepseek-ai/dsh/package.json"))
const dshBin = (product: string) => join(dirname(dshAnchor(product)), "lib/bin.js")
const env = () => ({ HOME: join(root, "home"), TMPDIR: join(root, "tmp"), PATH: "/usr/bin:/bin", DSH_TELEMETRY_DISABLED: "1" })

const install = () => {
  if (!existsSync(installed())) cpSync(standalone(), installed(), { recursive: true, mode: constants.COPYFILE_FICLONE })
}

beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mstack-supervise-")))
  const build = join(root, "build")
  for (const folder of [build, standalone(), env().HOME, env().TMPDIR]) mkdirSync(folder)
  for (const name of ["build.mjs", "package.json", "providers.yaml", "settings.yaml", "guidance", "src"]) cpSync(join(repo, name), join(build, name), { recursive: true })
  cpSync(join(repo, "node_modules"), join(root, "node_modules"), { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE })
  execFileSync(process.execPath, ["build.mjs"], { cwd: build, env: env(), stdio: "pipe" })
  for (const name of ["dist", "package.json", "providers.yaml", "settings.yaml", "guidance"]) cpSync(join(build, name), join(standalone(), name), { recursive: true })
}, 120_000)
afterAll(() => {
  if (root !== undefined) rmSync(root, { recursive: true, force: true })
})

const load = String.raw`
  import assert from "node:assert/strict";
  import { readFileSync, realpathSync } from "node:fs";
  import { createRequire } from "node:module";
  import { dirname, join } from "node:path";
  import { pathToFileURL } from "node:url";
  const [profile, anchor, plugin] = process.argv.slice(1);
  const fromDsh = createRequire(anchor);
  const loader = realpathSync(fromDsh.resolve("@deepseek-ai/dsh-app-boot"));
  assert.ok(loader.startsWith(join(dirname(anchor), "../dsh-app-boot/")));
  const { loadProfileDirectory } = await import(pathToFileURL(loader).href);
  const loaded = loadProfileDirectory("dsh", profile, anchor);
  assert.deepEqual(loaded.skippedBundles, []);
  assert.deepEqual(loaded.layers.map(layer => [layer.packageName, realpathSync(layer.packageDir)]), [
    ["@deepseek-ai/dsh-base", realpathSync(join(dirname(anchor), "../dsh-base"))],
    ["mstack-in-dsh", join(profile, "node_modules/mstack-in-dsh")],
  ]);
  const layer = loaded.layers[1];
  const rows = layer.patches.flatMap(patch => patch.insert ?? []);
  assert.deepEqual(rows.map(row => row.id).sort(), ["mstack", "mstack-accounts", "mstack-shell", "mstack-web-search"].sort());
  const presets = loaded.patches.flatMap(patch => patch.insert ?? []).filter(row => row.name === "@deepseek-ai/dsh-agent-preset");
  const roles = ["architect", "documenter", "general-cto", "infrastructure-cto", "line-cto", "operator", "product", "researcher", "reviewer", "writer"];
  for (const role of roles) assert.ok(presets.some(row => row.config.id === role || row.config.id.startsWith(role + "-")), role);
  for (const row of presets.filter(row => roles.some(role => row.config.id === role || row.config.id.startsWith(role + "-")))) {
    assert.ok(row.config.plugins.some(row => row.name === "mstack-in-dsh/guides"), row.config.id);
  }
  const main = await import(pathToFileURL(plugin).href);
  for (const name of ["index", "accounts", "shell", "search", "guides"]) {
    const file = join(layer.packageDir, name + ".mjs");
    assert.ok(readFileSync(file, "utf8").includes(JSON.stringify(pathToFileURL(plugin).href)));
    const shim = await import(pathToFileURL(file).href);
    if (name === "index") assert.equal(shim.apply, main.apply);
    else assert.equal(shim.default, main[name]);
  }
`

it.live("loads the complete generated profile before and after installing beside dsh", () =>
  Effect.gen(function*() {
    for (const neighbor of [false, true]) {
      if (neighbor) install()
      const product = neighbor ? installed() : standalone()
      const anchor = dshAnchor(product)
      expect(anchor).toBe(join(root, "node_modules/@deepseek-ai/dsh/package.json"))
      expect(JSON.parse(readFileSync(anchor, "utf8"))).toMatchObject({ version: "0.3.0-rc.4" })
      const fromDsh = createRequire(anchor)
      if (neighbor) expect(realpathSync(fromDsh.resolve("mstack/package.json"))).toBe(join(product, "package.json"))
      else expect(() => fromDsh.resolve("mstack/package.json")).toThrow(/Cannot find module/)
      const plugin = join(product, "dist/dsh/index.mjs")
      const { providers } = yield* Effect.fromResult(readYamlFile(yamlFiles.providers, readFileSync(join(product, "providers.yaml"), "utf8")))
      for (const old of [false, true]) {
        const dshHome = join(root, `profile-${neighbor}-${old}`)
        if (old) {
          const before = join(dshHome, "profiles/mstack")
          mkdirSync(join(before, "node_modules/mstack"), { recursive: true })
          writeFileSync(join(before, "package.json"), JSON.stringify({ name: "dsh-profile-mstack", dsh: { profile: { bundles: ["@deepseek-ai/dsh-base", "mstack"] } } }))
          writeFileSync(join(before, "node_modules/mstack/package.json"), JSON.stringify({ name: "mstack", dsh: { bundle: { patch: "cordis.patch.yml" } } }))
          writeFileSync(join(before, "node_modules/mstack/cordis.patch.yml"), "[]\n")
        }
        const profile = yield* writeProfile({ dshHome, plugin, providers, config: { project: "facturas", folder: root, mstackHome: join(env().HOME, ".mstack") } })
        execFileSync(process.execPath, ["--input-type=module", "-e", load, profile, anchor, plugin], { cwd: root, env: env(), stdio: "pipe" })
        if (old) expect(existsSync(join(profile, "node_modules/mstack/package.json"))).toBe(true)
      }
    }
  }).pipe(Effect.provide(layerSystem)), 120_000)

it.live("it starts dsh, pauses and ends from a shell, with what was built", () =>
  Effect.gen(function*() {
    install()
    const world = yield* makeWorld({ inside: outsideTemporary })
    yield* Effect.gen(function*() {
      const processes = yield* Processes
      const store = yield* Store
      const argsOf = (...args: ReadonlyArray<string>) => [executable(installed()), "supervise", ...args]
      const options = (caller: string) => ({ cwd: world.project, cleanEnv: true, env: { ...world.env, [callerVariable]: caller } })
      const supervise = (caller: string, ...args: ReadonlyArray<string>) =>
        Effect.map(
          processes.run(process.execPath, argsOf(...args), options(caller)),
          ({ exitCode, stderr, stdout }) => ({ code: exitCode, out: stdout.trim(), err: stderr })
        )

      const launch = Date.now()
      const supervisor = yield* processes.start(process.execPath, argsOf(), options("service"))
      const text = (side: typeof supervisor.stdout) => Stream.mkString(side.pipe(Stream.decodeText()))
      const stdout = yield* Effect.forkChild(text(supervisor.stdout))
      const stderr = yield* Effect.forkChild(text(supervisor.stderr))
      const running = yield* Effect.forkChild(supervisor.exitCode)
      const service = store.row("service", { name: "dsh" })
      const identify = Effect.gen(function*() {
        const owner = yield* processTable.row(supervisor.pid)
        expect(owner?.startedAt).toBe(supervisor.startedAt)
        const children = (yield* processTable.rows).filter((row) => row.parent === supervisor.pid && row.command.includes(`${dshBin(installed())} --profile mstack`))
        expect(children.length).toBeLessThanOrEqual(1)
        const child = children[0]
        if (child === undefined) return undefined
        return { pid: child.pid, startedAt: child.startedAt }
      })
      const notEnded = Effect.flatMap(Fiber.join(running), (code) => Effect.die(new Error(`supervisor ended before it was ready: ${code}`)))
      const dsh = yield* Effect.raceFirst(
        store.waitFor(identify), notEnded
      ).pipe(Effect.timeout("30 seconds"))
      const lease = store.row("lease", { name: "supervisor" })
      const beat = Effect.fnUntraced(function*(after?: string, holder?: string) {
        expect(yield* identify).toEqual(dsh)
        const current = yield* lease
        expect(current?.holder).toMatch(new RegExp(`^${supervisor.pid}/`))
        if (holder !== undefined) expect(current?.holder).toBe(holder)
        const row = yield* service
        if (row?.seen_at == null || (after !== undefined && row.seen_at <= after)) return undefined
        expect(row.pid).toBe(dsh.pid)
        expect(row.pid_started_at).toBe(dsh.startedAt)
        expect(Date.parse(row.seen_at)).toBeGreaterThanOrEqual(Math.floor(launch / 1000) * 1000)
        return { at: row.seen_at, holder: current?.holder }
      })
      const first = yield* Effect.raceFirst(store.waitFor(beat()), notEnded).pipe(Effect.timeout("30 seconds"))
      expect(Date.now() - launch).toBeLessThanOrEqual(30_000)
      const second = yield* Effect.raceFirst(store.waitFor(beat(first.at, first.holder)), notEnded).pipe(Effect.timeout("30 seconds"))
      expect(second.at > first.at).toBe(true)
      expect(existsSync(join(world.project, ".mstack/host/profiles/mstack/package.json"))).toBe(true)
      yield* Effect.logInfo(
        `supervisor ${supervisor.pid} (${supervisor.startedAt}); dsh ${dsh.pid} (${dsh.startedAt}); seen at ${first.at}, ${second.at}`
      )

      expect(yield* supervise("owner", "--pause")).toEqual({ code: 0, out: "paused", err: "" })
      expect(yield* processes.isAlive(dsh)).toBe(true)
      expect(yield* supervise("owner", "--stop")).toEqual({ code: 0, out: "stopped", err: "" })
      expect(yield* Fiber.join(running)).toBe(0)
      expect((yield* Fiber.join(stdout)).trim()).toBe("stopped")
      expect(yield* Fiber.join(stderr)).toBe("")
      expect(yield* lease).toBeUndefined()
      expect(yield* processes.isAlive(dsh)).toBe(false)
      expect((yield* processTable.rows).some((row) => row.group === supervisor.pid || row.group === dsh.pid)).toBe(false)
      expect(yield* store.rows("process", { state: "running" })).toEqual([])
      expect(yield* store.rows("session")).toEqual([])
      expect(readFileSync(logOf(world.project), "utf8")).not.toMatch(/ error |dsh starts again/)
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 120_000)
