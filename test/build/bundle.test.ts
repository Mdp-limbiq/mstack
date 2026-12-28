import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, it } from "vitest"
import { fingerprintOf } from "../../src/core/schema/telemetry.ts"

// `dist/` as it is installed, with the sample program of the frame in place of the real ones.

const repo = fileURLToPath(new URL("../../", import.meta.url))
let home: string
let root: string

const node = (args: ReadonlyArray<string>, { cwd = home, env = {}, input = "" }: { cwd?: string; env?: Record<string, string>; input?: string } = {}) => {
  const { status, stderr, stdout } = spawnSync(process.execPath, args, {
    cwd,
    env: { PATH: process.env["PATH"], HOME: home, ...env },
    input,
    encoding: "utf8"
  })
  return { code: status, out: stdout, err: stderr }
}
const mstack = (args: ReadonlyArray<string>, more: Parameters<typeof node>[1] = {}) => node([join(root, "dist", "mstack.mjs"), ...args], more)

beforeAll(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mstack-bundle-")))
  root = join(home, "package")
  mkdirSync(join(root, "src", "programs"), { recursive: true })
  for (const name of ["build.mjs", "package.json", "settings.yaml", "src/core", "src/platform", "src/owner-text", "src/main.ts", "src/modules.ts", "src/programs/index.ts", "src/programs/account/index.ts"]) {
    cpSync(join(repo, name), join(root, name), { recursive: true })
  }
  symlinkSync(join(repo, "node_modules"), join(root, "node_modules"))
  const registry = join(root, "src", "core", "program", "contracts")
  renameSync(join(registry, "index.ts"), join(registry, "real.ts"))
  writeFileSync(join(registry, "index.ts"), `import { contracts as real } from "./real.ts"
import { sampleContract } from "../fixtures/sample.ts"
export const contracts = [...real, sampleContract, ...["broken", "late", "promise", "pieces"].map((name) => ({ ...sampleContract, name }))]
export const wholeNames = contracts.map(({ name }) => name)
`)
  writeFileSync(join(root, "src", "programs", "unregistered.ts"), `throw new Error("no contract")\n`)
  writeFileSync(join(root, "src", "programs", "sample.ts"), `export { default } from "../core/program/fixtures/sample.ts"\n`)
  writeFileSync(join(root, "src", "programs", "broken.ts"), `throw new Error("it does not load")\n`)
  for (const [name, breaks] of [["late", `setTimeout(() => { throw new Error("late") }, 0)`], ["promise", `Promise.reject(new Error("late"))`]]) {
    writeFileSync(
      join(root, "src", "programs", `${name}.ts`),
      `import { Effect, Layer } from "effect"
import { sampleContract } from "../core/program/fixtures/sample.ts"
import { contract, program } from "../core/program/contract.ts"
const its = contract({ ...sampleContract, name: "${name}", forms: { only: sampleContract.forms.nothing } })
export default program(its, { only: { run: () => Effect.sync(() => { ${breaks} }).pipe(Effect.andThen(Effect.never)) } }, Layer.empty)\n`
    )
  }
  mkdirSync(join(root, "src", "core", "state"), { recursive: true })
  writeFileSync(join(root, "src", "core", "state", "call-log.ts"), `export { default } from "../program/fixtures/calls.ts"\n`)
  // A folder whose files are found by their name
  const found = join(root, "src", "dsh", "supervisor", "fibers")
  mkdirSync(found, { recursive: true })
  for (const name of ["index", "one"]) {
    writeFileSync(join(found, `${name}.ts`), `export default "${name}"\n`)
  }
  writeFileSync(
    join(root, "src", "programs", "pieces.ts"),
    `import { importModule, modulesIn } from "../modules.ts"
const [state, stages] = await Promise.all(["core/state/index", "core/stages/index"].map((path) => importModule(path)))
throw new Error([...Object.keys(state!).sort(), Object.hasOwn(stages!, "layerStages"), importModule("core/nothing/index"), ...Object.keys(await modulesIn("dsh/supervisor/fibers"))].join(" "))\n`
  )
  const { code, err } = node(["build.mjs"], { cwd: root })
  if (code !== 0) throw new Error(err)
})
afterAll(() => rmSync(home, { recursive: true, force: true }))

describe("the bundle", () => {
  it("runs a program, and says what it does not have", () => {
    const echo = mstack(["sample", "echo"], { input: "$1500 \"x\"\n", env: { SAMPLE_CALLS: join(home, "calls-of-echo") } })
    expect(echo).toEqual({ code: 0, out: "$1500 \"x\"\n", err: "" })
    expect(mstack(["--version"]).out).toBe("mstack 2.0.3\n")
    expect(mstack(["--help"]).out).toContain("record put")
    expect(mstack(["merge", "x"])).toMatchObject({ code: 3, out: "" })
    expect(mstack(["merge", "x"]).err).toContain("mstack merge")
    expect(mstack(["nothing-like-it"])).toMatchObject({ code: 2 })
    expect(mstack(["unregistered"])).toMatchObject({ code: 2 })
    expect(mstack([])).toMatchObject({ code: 2 })
    expect(mstack(["account", "steal"])).toMatchObject({ code: 2 })
    expect(mstack(["account", "status"])).toMatchObject({ code: 3 })
  })

  it("fails for a release while a program is missing", () => {
    const { code, err } = node(["build.mjs", "--all"], { cwd: root, env: { MSTACK_DIST: join(home, "other") } })
    expect(code).toBe(1)
    expect(err).toContain("merge")
    expect(err).toContain("account status")
  })

  it("fails for a release with no call log", () => {
    const calls = join(root, "src", "core", "state", "call-log.ts")
    renameSync(calls, `${calls}.away`)
    const { code, err } = node(["build.mjs", "--all"], { cwd: root, env: { MSTACK_DIST: join(home, "other") } })
    renameSync(`${calls}.away`, calls)
    expect(code).toBe(1)
    expect(err).toContain("src/core/state/call-log.ts")
  })

  it("ends with 3 when a program does not load, or breaks where nobody waits", () => {
    expect(mstack(["broken"])).toEqual({ code: 3, out: "", err: "mstack: could not run: it does not load\n" })
    for (const name of ["late", "promise"]) {
      const calls = join(home, `calls-of-${name}`)
      const { code, err, out } = mstack([name], { env: { SAMPLE_CALLS: calls } })
      expect({ code, out }).toEqual({ code: 3, out: "" })
      expect(err).toMatch(new RegExp(`^mstack ${name}: a fault of mstack: Error: late\\n( +at .*\\n)+$`))
      expect(JSON.parse(readFileSync(calls, "utf8"))).toMatchObject({ kind: "end", program: name, exit_code: 3, failure: { class: "Error" } })
    }
  })

  it("has the pieces that are loaded by name, and an index is not one of the files of its folder", () => {
    expect(mstack(["pieces"]).err).toBe("mstack: could not run: layerMachineStore layerStore layerStores stateFolder true  one\n")
  })

  it("finds the form of account after an option", () => {
    expect(mstack(["account", "--project", "list", "status"]).err).toContain("mstack account status")
    expect(mstack(["account", "--by", "role", "report"]).err).toContain("mstack account report")
  })

  it("leaves a fingerprint with places of the package and nothing else", () => {
    const calls = join(home, "calls")
    expect(mstack(["sample", "end", "broken"], { env: { SAMPLE_CALLS: calls } }).code).toBe(3)
    const text = readFileSync(calls, "utf8")
    const { failure } = JSON.parse(text) as { failure: Parameters<typeof fingerprintOf>[0] & { readonly fingerprint: string } }
    const files = JSON.parse(readFileSync(join(root, "dist", "files.json"), "utf8")) as ReadonlyArray<string>
    expect(failure).toMatchObject({ program: "sample end", version: "2.0.3", class: "TypeError" })
    expect(failure.frames.length).toBeGreaterThan(0)
    for (const frame of failure.frames) expect(files).toContain(/^dist\/(.+\.mjs):\d+:\d+$/.exec(frame)![1])
    expect(failure.fingerprint).toBe(fingerprintOf(failure))
    expect(text).not.toMatch(/secret|somebody|mstack-bundle/)
  })

  it("starts in under 100 ms", () => {
    const timed = (run: () => void) => {
      const from = performance.now()
      run()
      return performance.now() - from
    }
    // The best of several, and beside each one a Node that does nothing: on a busy computer both are slow
    const pairs = Array.from({ length: 10 }, () => [
      timed(() => expect(mstack(["sample", "nothing"], { env: { SAMPLE_CALLS: join(home, "calls-of-time") } }).code).toBe(0)),
      timed(() => execFileSync(process.execPath, ["-e", "0"]))
    ] as const)
    const times = pairs.map(([its]) => its).sort((a, b) => a - b)
    const bare = Math.min(...pairs.map(([, node]) => node))
    console.log(`start: ${times.map((one) => Math.round(one)).join(", ")} ms; Node alone ${Math.round(bare)} ms`)
    expect(times[0]).toBeLessThan(Math.max(100, 4 * bare))
  })
})
