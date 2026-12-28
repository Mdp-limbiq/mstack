import { assert, describe, it } from "@effect/vitest"
import { Effect } from "effect"
import { createRequire } from "node:module"
import { join } from "node:path"
import { makeWorld } from "../../test/support/world.ts"
import type { WorldOptions } from "../../test/support/world.ts"
import { others } from "../core/capabilities/fixtures/project.ts"
import { Files, Processes } from "../core/services/platform.ts"
import { findBrowser } from "../dsh/roles/mcp/find-browser.ts"
import { layerSystem } from "../platform/layer.ts"

// The program as a shell starts it, with its stores, the sandbox of dsh and servers that are real.

const makeProject = Effect.fnUntraced(function*(options: WorldOptions) {
  const processes = yield* Processes
  const world = yield* makeWorld(options)
  const run = (...args: ReadonlyArray<string>) =>
    processes.run(process.execPath, [join(import.meta.dirname, "../main.ts"), "capabilities", ...args], { cwd: world.project, env: world.env, cleanEnv: true })
  return Object.assign(run, { world })
})
const hasBrowser = (() => {
  try {
    return findBrowser() !== ""
  } catch {
    return false
  }
})()
const rowsOf = (stdout: string) => stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line) as { readonly role: string; readonly name: string; readonly there: boolean; readonly says: string })

describe("mstack capabilities", () => {
  it.live("ends with 1 when a product with pages has no browser, and with 0 when it works", () =>
    Effect.gen(function*() {
      const without = yield* (yield* makeProject({ mstackYaml: { product: ["web"] } }))()
      assert.strictEqual(without.exitCode, 1)
      assert.match(without.stdout, /^reviewer {2}browser {2}no {2}the product needs it, and `capabilities\.browser` of the project gives none to this role$/m)

      const run = yield* makeProject({
        mstackYaml: { product: ["web"] },
        project: { capabilities: { browser: { command: others("/dev/null"), roles: ["writer", "reviewer"] } } }
      })
      const its = yield* run()
      assert.strictEqual(its.exitCode, 0)
      assert.match(its.stdout, /^reviewer {2}browser {2}yes {2}1\.4\.0 {2}.* was started in the sandbox, and gives find, remove, change$/m)
      const asked = yield* run("--probe", "--json")
      assert.strictEqual(asked.exitCode, 0)
      assert.isTrue(rowsOf(asked.stdout).find(({ name, role }) => role === "writer" && name === "browser")!.there)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live.skipIf(!hasBrowser)("asks to a real browser from two shells at once, and both say that it works", () =>
    Effect.gen(function*() {
      const run = yield* makeProject({
        mstackYaml: { product: ["web"] },
        project: { capabilities: { browser: { command: ["mstack-browser"], roles: ["writer", "reviewer"] } } }
      })
      for (const { exitCode, stdout } of yield* Effect.all([run("--probe"), run("--probe")], { concurrency: 2 })) {
        assert.match(stdout, /^reviewer {2}browser {2}yes {2}/m)
        assert.strictEqual(exitCode, 0)
      }
      assert.isFalse((yield* (yield* Files).list(join(run.world.state, "servers/browser"))).some((name) => name.startsWith("probe-")))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 120_000)

  it.live("ends with 1 when dsh said that the model of who reviews sees no pictures, and that of another dsh counts for nothing", () =>
    Effect.gen(function*() {
      const files = yield* Files
      const run = yield* makeProject({
        mstackYaml: { product: ["web"] },
        project: { capabilities: { browser: { command: others("/dev/null"), roles: ["writer", "reviewer"] } } }
      })
      const { version } = createRequire(import.meta.url)("@deepseek-ai/dsh/package.json") as { readonly version: string }
      const keep = (its: string) =>
        files.write(
          join(run.world.state, "capabilities/role-reviewer.json"),
          JSON.stringify({ role: "reviewer", model: "model-b", version: its, has: ["web"], asked_at: "2026-12-23T10:00:00.000Z" })
        )
      yield* keep(version)
      const missing = yield* run()
      assert.strictEqual(missing.exitCode, 1)
      assert.match(missing.stdout, /^reviewer {2}image-input {2}no .* dsh does not give it to a session with the model model-b$/m)
      yield* keep("0.0.1-old")
      const old = yield* run()
      assert.strictEqual(old.exitCode, 0)
      assert.match(old.stdout, /^reviewer {2}web {2}no {2}dsh \S+ was not asked yet/m)
      assert.notInclude(old.stdout, "0.0.1-old")
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("needs no browser for a product with no pages", () =>
    Effect.gen(function*() {
      const { exitCode, stdout } = yield* (yield* makeProject({}))("--json")
      assert.strictEqual(exitCode, 0)
      assert.isFalse(rowsOf(stdout).some(({ name }) => name === "browser"))
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.live("counts nothing in a project with no sessions, and takes --since only with --report", () =>
    Effect.gen(function*() {
      const run = yield* makeProject({})
      const report = yield* run("--report", "--since", "2026-12-01")
      assert.deepStrictEqual([report.exitCode, report.stdout.trim()], [0, ""])
      const { exitCode, stderr } = yield* run("--since", "2026-12-01")
      assert.strictEqual(exitCode, 2)
      assert.match(stderr, /--since goes with --report/)
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)
})
