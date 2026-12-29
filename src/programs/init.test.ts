import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Result } from "effect"
import type { Scope } from "effect"
import type { TestOptions } from "vitest"
import { existsSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs"
import { DatabaseSync } from "node:sqlite"
import { join } from "node:path"
import { outsideTemporary } from "../../test/support/world.ts"
import type { World, WorldOptions } from "../../test/support/world.ts"
import { program as makeProgram } from "../core/program/contract.ts"
import { runHere } from "../core/program/fixtures/here.ts"
import { killedAtEach } from "../core/records/fixtures/killed.ts"
import * as machine from "../core/records/fixtures/machine.ts"
import { emptyParts } from "../core/infrastructure/leak-runbook.ts"
import { layerSystem, withRecords } from "../core/records/fixtures/world.ts"
import { firstRecords, readFirstProject } from "../core/records/new-project/first-records.ts"
import { parseYaml, printYaml } from "../core/schema/codec.ts"
import { Uuid } from "../core/schema/ids.ts"
import { readYamlFile, yamlFiles } from "../core/schema/machine/index.ts"
import { Files, Git, Processes } from "../core/services/platform.ts"
import type { Locks } from "../core/services/platform.ts"
import { AlreadyKept, CallLog } from "../core/services/call-log.ts"
import { Records } from "../core/services/records.ts"
import layerCallLog from "../core/state/call-log.ts"
import program from "./init.ts"

const given = {
  name: "Facturas",
  goal: "Que un estudio contable facture sin errores de fecha",
  reality_test: "Tres estudios la usan un mes sin pedir ayuda",
  level: "pilot",
  owner_language: "es",
  roles: { "general-cto": { model: "model-a", effort: "high", pool: "main" } }
}

interface Setting extends WorldOptions {
  readonly accounts?: Partial<typeof machine.accounts>
  readonly providers?: typeof machine.providers.providers
}
/** `apart`: in a process of its own, as a person runs it. For what only a process shows. */
type Init = (more?: { readonly apart?: boolean; readonly text?: string; readonly args?: ReadonlyArray<string>; readonly cwd?: string; readonly caller?: string; readonly env?: Readonly<Record<string, string>> }) => Effect.Effect<
  { readonly exitCode: number; readonly stdout: string; readonly stderr: string },
  unknown,
  Processes | Git | Files | Locks
>

/** By default the repository has no records branch and is outside the temporary folder. */
const test = (
  name: string,
  { accounts, providers = machine.providers.providers, ...options }: Setting,
  body: (init: Init, world: World, records: ReturnType<typeof withRecords> extends Effect.Effect<infer A, any, any> ? A extends { records: infer R } ? R : never : never) => Effect.Effect<
    void,
    unknown,
    Scope.Scope | Git | Files | Processes | Locks
  >,
  how?: TestOptions
) =>
  it.live(name, () =>
    Effect.gen(function*() {
      const { records, world } = yield* withRecords({ bare: true, inside: outsideTemporary, ...options })
      mkdirSync(world.mstackHome, { recursive: true })
      writeFileSync(join(world.mstackHome, "providers.yaml"), printYaml({ ...machine.providers, providers }))
      writeFileSync(join(world.mstackHome, "accounts.yaml"), printYaml({ ...machine.accounts, ...accounts }))
      const init: Init = ({ apart = false, args = [], caller = "owner:terminal", cwd = world.project, env = world.env, text = printYaml(given) } = {}) => {
        const its = { ...env, MSTACK_CALLER: caller }
        if (!apart) return runHere(program, { args, cwd, env: its, input: { project: text } })
        return Effect.flatMap(Processes, (processes) =>
          processes.run(process.execPath, [join(import.meta.dirname, "../main.ts"), "init", ...args], { cwd, env: its, cleanEnv: true, stdin: text }))
      }
      yield* body(init, world, records)
    }).pipe(Effect.provide(layerSystem)), how)

const read = (...path: ReadonlyArray<string>) => readFileSync(join(...path), "utf8")
const machineFile = (world: World, name: "accounts" | "projects") =>
  Result.getOrThrow(readYamlFile<any>(yamlFiles[name], read(world.mstackHome, `${name}.yaml`))) as any
const files = { "package.json": JSON.stringify({ scripts: { test: "x" } }), "package-lock.json": "{}" }

const firstId = Uuid.make("83a98d97-7d79-4501-9a7c-4792b1f0da25")
const nextId = Uuid.make("b66b9584-1027-4cb8-b53a-43cee8823974")
const childText = printYaml({ ...given, name: "Child" })

const withCallLog = (world: World, cwd: string): Init => ({ args = [], text = childText, caller = "owner:terminal", cwd: folder = cwd } = {}) =>
  runHere(program, { args, cwd: folder, env: { ...world.env, MSTACK_CALLER: caller }, input: { project: text }, calls: layerCallLog })

const nested = Effect.fnUntraced(function*(world: World, parent = "build/worlds") {
  const git = yield* Git
  const child = join(world.project, parent, "child")
  const sub = join(child, "sub")
  mkdirSync(sub, { recursive: true })
  yield* git.run(child, ["init", "--quiet", "--initial-branch=main"])
  yield* git.run(child, ["-c", "user.name=Owner", "-c", "user.email=o@example.com", "commit", "--quiet", "--allow-empty", "-m", "Child"])
  return { child, sub }
})

const snapshot = (folder: string, skip: ReadonlyArray<string> = []): ReadonlyArray<unknown> =>
  readdirSync(folder, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)).flatMap<unknown>((entry) => {
    const path = join(folder, entry.name)
    if (skip.includes(path)) return []
    return entry.isDirectory() ? [[entry.name, snapshot(path, skip)]] : [[entry.name, readFileSync(path)]]
  })

const callsAt = (file: string) => {
  if (!existsSync(file)) return []
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    return db.prepare("SELECT * FROM call WHERE program = 'init' ORDER BY request_id").all()
  } finally {
    db.close()
  }
}

const thisCall = ["--json", "--request-id", firstId]

describe("init chooses and repeats the same repository", () => {
  for (const apart of [false, true]) {
    const via = apart ? "CLI" : "in process"
    for (const byName of [false, true]) {
      test(`keeps the selected parent by ${byName ? "name" : "path"} (${via})`, { bare: false }, (init, world) =>
        Effect.gen(function*() {
          const { child, sub } = yield* nested(world)
          const before = snapshot(child)
          const answer = yield* init({ apart, cwd: sub, text: childText, args: ["--project", byName ? "facturas" : world.project] })
          expect(answer).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: has-mstack\n") })
          expect(snapshot(child)).toEqual(before)
        }))
    }

    for (const explicit of [false, true]) {
      test(`keeps the ${explicit ? "explicit" : "implicit"} child result, never returning it for another target (${via})`, { bare: false }, (init, world) =>
        Effect.gen(function*() {
          const { child, sub } = yield* nested(world)
          const run: Init = apart ? (options) => init({ cwd: sub, text: childText, ...options, apart }) : withCallLog(world, sub)
          const machineDb = join(world.mstackHome, "machine.db")
          const outerDb = join(world.state, "state.db")
          const except = [child, `${child}-controller`]
          const before = snapshot(world.project, except)
          const outerCalls = callsAt(outerDb)
          const started = yield* run({ args: explicit ? [...thisCall, "--project", child] : thisCall })
          expect(started).toMatchObject({ exitCode: 0, stderr: "", stdout: expect.stringContaining('"project":"child"') })
          expect(existsSync(join(child, "mstack.yaml"))).toBe(true)
          expect(existsSync(join(child, ".mstack/records/project.yaml"))).toBe(true)
          expect(snapshot(world.project, except), "the outer project was written").toEqual(before)
          expect(callsAt(outerDb)).toEqual(outerCalls)
          const original = callsAt(machineDb)
          expect(original).toMatchObject([{ request_id: firstId, exit_code: 0, version: "3.0.5", output: expect.stringContaining('"project":"child"') }])

          const alias = join(world.root, "child link")
          symlinkSync(child, alias)
          const head = yield* (yield* Git).run(child, ["show-ref"])
          for (const asked of ["child", child, alias]) {
            expect(yield* run({ args: [...thisCall, "--project", asked] })).toEqual(started)
          }
          expect(yield* run({ args: thisCall })).toEqual(started)
          for (const asked of ["facturas", world.project]) {
            expect(yield* run({ args: [...thisCall, "--project", asked] })).toMatchObject({
              exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: same-request-id\n")
            })
          }
          for (const id of [firstId, nextId]) {
            expect(yield* run({ args: ["--json", "--request-id", id, "--project", "unknown"] })).toMatchObject({
              exitCode: 2, stdout: "", stderr: expect.stringContaining("there is no project `unknown`")
            })
          }
          expect(yield* run({ args: ["--json", "--request-id", nextId] })).toMatchObject({
            exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: has-mstack\n")
          })
          expect(yield* run({ args: thisCall, text: printYaml({ ...given, name: "New" }) })).toMatchObject({
            exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: same-request-id\n")
          })
          expect(yield* run({ args: thisCall })).toEqual(started)
          expect(yield* (yield* Git).run(child, ["show-ref"])).toBe(head)
          expect(callsAt(machineDb).find((one) => one["request_id"] === firstId)).toEqual(original[0])
        }))
    }

    for (const ownerIsLinked of [false, true]) {
      test(`does not take shared records from the ${ownerIsLinked ? "linked" : "main"} root (${via})`, {}, (init, world) =>
        Effect.gen(function*() {
          const linked = join(ownerIsLinked ? world.root : world.project, "linked worktree")
          yield* world.git("worktree", "add", "--quiet", "-b", "linked", linked, world.base)
          const [owner, other] = ownerIsLinked ? [linked, world.project] : [world.project, linked]
          const run: Init = apart ? (options) => init({ apart, ...options }) : withCallLog(world, other)
          const start = [...thisCall, "--project", owner]
          const success = yield* run({ cwd: owner, args: start, text: printYaml(given) })
          expect(success).toMatchObject({ exitCode: 0, stderr: "", stdout: expect.stringContaining('"project":"facturas"') })
          const seen = yield* run({ cwd: owner, args: ["--json", "--project", owner], text: printYaml(given) })
          expect(seen.exitCode).toBe(1)

          const machineDb = join(world.mstackHome, "machine.db")
          const saved = callsAt(machineDb).find((row) => row["request_id"] === firstId)
          expect(saved).toMatchObject({ exit_code: 0, output: expect.stringContaining('"project":"facturas"') })
          const registry = read(world.mstackHome, "projects.yaml")
          const mainBefore = snapshot(world.project, [linked])
          const linkedBefore = snapshot(linked)
          for (const selection of [["--project", other], []]) {
            const answer = yield* run({ cwd: other, text: childText, args: ["--json", "--request-id", nextId, ...selection] })
            expect(answer).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: has-mstack\n") })
            expect(answer.stderr).toContain(owner)
            expect(callsAt(machineDb).find((row) => row["request_id"] === nextId)).toMatchObject({
              program: "init", version: "3.0.5", exit_code: 1, output: null, failure: null
            })
            expect(yield* run({ cwd: other, args: [...thisCall, ...selection], text: printYaml(given) })).toMatchObject({
              exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: has-mstack\n")
            })
            expect(callsAt(machineDb).find((row) => row["request_id"] === firstId)).toEqual(saved)
            expect(snapshot(world.project, [linked])).toEqual(mainBefore)
            expect(snapshot(linked)).toEqual(linkedBefore)
            expect(read(world.mstackHome, "projects.yaml")).toBe(registry)
          }
          expect(yield* run({ cwd: owner, args: start, text: printYaml(given) })).toEqual(success)
        }))
    }

    test(`records invalid selections without changing a kept init result (${via})`, { bare: false }, (init, world) =>
      Effect.gen(function*() {
        const { child, sub } = yield* nested(world)
        const run: Init = apart ? (options) => init({ cwd: sub, text: childText, ...options, apart }) : withCallLog(world, sub)
        const start = [...thisCall, "--project", child]
        const success = yield* run({ args: start })
        expect(success).toMatchObject({ exitCode: 0, stderr: "", stdout: expect.stringContaining('"project":"child"') })
        const machineDb = join(world.mstackHome, "machine.db")
        const original = callsAt(machineDb).find((one) => one["request_id"] === firstId)
        expect(original).toMatchObject({ exit_code: 0, output: expect.stringContaining('"project":"child"') })

        const portfolio = join(world.root, "portfolio")
        const broken = join(world.root, "unreadable-selection")
        mkdirSync(portfolio)
        mkdirSync(broken)
        writeFileSync(join(portfolio, "controller.yaml"), printYaml({ format: "2.0", projects: ["facturas", "child"] }))
        writeFileSync(join(broken, "controller.yaml"), "projects: [\n")
        const cases = [
          { cwd: sub, args: ["--project", "unknown"], code: 2, message: "there is no project `unknown`", id: nextId },
          { cwd: portfolio, args: [], code: 2, message: "this folder has 2 projects", id: Uuid.make("00000000-0000-4000-8000-000000000003") },
          { cwd: broken, args: [], code: 3, message: "controller.yaml", id: Uuid.make("00000000-0000-4000-8000-000000000004") }
        ]
        const before = snapshot(world.project)
        const controllerBefore = snapshot(`${child}-controller`)
        for (const { cwd, args, code, message, id } of cases) {
          for (const requestId of [id, undefined]) {
            const seen = new Set(callsAt(machineDb).map((one) => one["request_id"]))
            const request = requestId === undefined ? [] : ["--request-id", requestId]
            expect(yield* run({ cwd, args: ["--json", ...request, ...args] })).toMatchObject({
              exitCode: code, stdout: "", stderr: expect.stringContaining(message)
            })
            const added = callsAt(machineDb).filter((one) => !seen.has(one["request_id"]))
            expect(added).toMatchObject([{
              request_id: requestId ?? expect.stringMatching(/^[0-9a-f-]{36}$/),
              program: "init", version: "3.0.5", exit_code: code, output: null,
              failure: code === 3 ? expect.stringMatching(/^[0-9a-f]{64}$/) : null
            }])
            expect(added[0]?.["seconds"]).toBeGreaterThanOrEqual(0)
            if (code === 3) {
              const db = new DatabaseSync(machineDb, { readOnly: true })
              try {
                const fingerprint = added[0]?.["failure"]
                if (typeof fingerprint !== "string") throw new Error("The failed call has no fingerprint")
                expect(db.prepare("SELECT * FROM failure WHERE fingerprint = ?").get(fingerprint)).toMatchObject({
                  program: "init", version: "3.0.5", class: "Unavailable"
                })
              } finally {
                db.close()
              }
            }
          }
          expect(yield* run({ cwd, args: [...thisCall, ...args] })).toMatchObject({
            exitCode: code, stdout: "", stderr: expect.stringContaining(message)
          })
          expect(callsAt(machineDb).find((one) => one["request_id"] === firstId)).toEqual(original)
        }
        expect(snapshot(world.project)).toEqual(before)
        expect(snapshot(`${child}-controller`)).toEqual(controllerBefore)
        expect(yield* run({ args: start })).toEqual(success)
        expect(callsAt(machineDb).find((one) => one["request_id"] === firstId)).toEqual(original)
      }))
  }

  test("warns without changing the selection error when its time cannot be kept", { bare: false }, (init, world) =>
    Effect.gen(function*() {
      const machineDb = join(world.mstackHome, "machine.db")
      writeFileSync(machineDb, "not SQLite")
      const before = snapshot(world.project)
      const answer = yield* init({ apart: true, args: ["--json", "--project", "unknown"] })
      expect(answer).toMatchObject({ exitCode: 2, stdout: "" })
      expect(answer.stderr).toContain("there is no project `unknown`")
      expect(answer.stderr.match(/the time of this call was not kept/g)).toEqual(["the time of this call was not kept"])
      expect(read(machineDb)).toBe("not SQLite")
      expect(snapshot(world.project)).toEqual(before)
    }))

  for (const folder of ["ordinary", ".mstack", ".mstack/workspaces", ".mstack-other", "shared"] as const) {
    test(`only prefers an independent unmanaged Git root (${folder})`, { bare: false }, (init, world) =>
      Effect.gen(function*() {
        const git = yield* Git
        let at = join(world.project, folder)
        if (folder === ".mstack-other" || folder === ".mstack/workspaces") at = (yield* nested(world, folder)).sub
        else if (folder === ".mstack") yield* git.run(at, ["init", "--quiet", "--initial-branch=main"])
        else if (folder === "shared") yield* world.git("worktree", "add", "--quiet", "-b", "shared", at, "mstack/records")
        else mkdirSync(at)
        const answer = yield* init({ cwd: at, text: childText, args: ["--json"] })
        if (folder === ".mstack-other") {
          expect(answer).toMatchObject({ exitCode: 0, stderr: "" })
          expect(existsSync(join(at, "../mstack.yaml"))).toBe(true)
        } else {
          expect(answer).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: has-mstack\n") })
          expect(answer.stderr).toContain(`${world.project} has mstack already`)
          expect(existsSync(join(at, folder === ".mstack/workspaces" ? "../mstack.yaml" : "mstack.yaml"))).toBe(false)
        }
      }))
  }

  test("uses the nearest marker of an independent clone", { bare: false }, (init, world) =>
    Effect.gen(function*() {
      const clone = join(world.project, "clone")
      const git = yield* Git
      yield* git.run(world.project, ["clone", "--quiet", "--no-hardlinks", ".", clone])
      const before = snapshot(clone)
      const taken = yield* init({ cwd: clone, text: childText })
      expect(taken).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining(`${clone} has mstack already`) })
      expect(snapshot(clone)).toEqual(before)
      const { child, sub } = yield* nested(world, "clone/build/worlds")
      expect(yield* init({ cwd: sub, text: childText })).toMatchObject({ exitCode: 0, stderr: "" })
      expect(existsSync(join(child, "mstack.yaml"))).toBe(true)
    }))

  test("refuses an ambiguous portfolio but allows its choice with the original individual witness", { bare: false }, (_init, world) =>
    Effect.gen(function*() {
      const { child, sub } = yield* nested(world)
      const run = withCallLog(world, sub)
      const started = yield* run({ args: [...thisCall, "--project", child] })
      expect(started.exitCode, started.stderr).toBe(0)
      const portfolio = join(world.root, "portfolio")
      mkdirSync(portfolio)
      const chat = { tool: "codex", id: "portfolio-chat", registered_at: "2026-12-26T11:00:00Z" }
      writeFileSync(join(portfolio, "controller.yaml"), printYaml({ format: "2.0", projects: ["child", "facturas"], chat }))
      const individual = join(`${child}-controller`, "controller.yaml")
      writeFileSync(individual, printYaml({ format: "2.0", project: child, host: null, chat }))
      const options = { cwd: portfolio, caller: "chat:codex=portfolio-chat" }
      expect(yield* run({ ...options, args: thisCall })).toMatchObject({ exitCode: 2, stdout: "" })
      expect(yield* run({ ...options, args: [...thisCall, "--project", "child"] })).toEqual(started)
      expect(yield* run({ caller: "chat:codex=other", args: thisCall })).toMatchObject({
        exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: not-yours\n")
      })
      writeFileSync(individual, printYaml({ format: "2.0", projects: ["child", "facturas"] }))
      expect(yield* run({ args: thisCall })).toMatchObject({ exitCode: 3, stdout: "" })
    }))

  test("does not recover the old result for a name given to another repository", { bare: false }, (_init, world) =>
    Effect.gen(function*() {
      const { child, sub } = yield* nested(world)
      const run = withCallLog(world, sub)
      const started = yield* run({ args: [...thisCall, "--project", child] })
      expect(started.exitCode, started.stderr).toBe(0)
      const other = yield* nested(world, "other")
      const controller = `${other.child}-controller`
      mkdirSync(controller)
      writeFileSync(join(controller, "controller.yaml"), printYaml({ format: "2.0", project: other.child, host: null }))
      const registry = join(world.mstackHome, "projects.yaml")
      const before = readFileSync(registry)
      const head = snapshot(other.child)
      writeFileSync(registry, printYaml({ format: "2.0", projects: [] }))
      expect(yield* run({ args: thisCall })).toMatchObject({ exitCode: 3, stdout: "" })
      writeFileSync(registry, printYaml({ format: "2.0", projects: [{ name: "child", path: other.child, controller, host: null }] }))
      expect(yield* run({ args: [...thisCall, "--project", "child"] })).toMatchObject({ exitCode: 3, stdout: "" })
      expect(snapshot(other.child)).toEqual(head)
      writeFileSync(registry, before)
      expect(yield* run({ args: thisCall })).toEqual(started)
    }))

  test("checks the target also when another result wins the id during execution", { bare: false }, (_init, world) =>
    Effect.gen(function*() {
      const { child, sub } = yield* nested(world)
      const started = yield* withCallLog(world, sub)({ args: [...thisCall, "--project", child] })
      expect(started.exitCode, started.stderr).toBe(0)
      const pretend = makeProgram(program.contract, {
        only: { run: (_given, { requestId }) => new AlreadyKept({ request_id: requestId }) }
      }, Layer.empty)
      for (const [asked, code] of [[child, 0], [world.project, 1]] as const) {
        let searches = 0
        const calls = Layer.effect(CallLog, Effect.map(CallLog, (log) => CallLog.of({
          find: (id) => Effect.suspend(() => ++searches === 1 ? Effect.undefined : log.find(id)),
          keep: () => Effect.die("The first result must not be kept again"),
          end: () => Effect.die("Replaying must not leave a row")
        }))).pipe(Layer.provide(layerCallLog))
        const answer = yield* runHere(pretend, {
          args: [...thisCall, "--project", asked], cwd: sub, env: { ...world.env, MSTACK_CALLER: "owner:terminal" },
          input: { project: childText }, calls
        })
        expect(searches).toBe(2)
        if (code === 0) expect(answer).toEqual(started)
        else expect(answer).toMatchObject({ exitCode: 1, stdout: "", stderr: expect.stringContaining("refused: same-request-id\n") })
      }
    }))
})

describe("init", () => {
  it.effect("writes extra project fields in their original order after the defaults", () =>
    Effect.gen(function*() {
      const { project } = yield* readFirstProject(`custom: true\n"3": next\n${printYaml(given)}`, [])
      const file = firstRecords(project).find(({ path }) => path === "project.yaml")!
      expect(file.content.endsWith("custom: true\n\"3\": next\n")).toBe(true)
    }))

  it.effect("keeps the environments the controller wrote in project.yaml", () =>
    Effect.gen(function*() {
      const environments = ["Development", "Production"]
      const { project } = yield* readFirstProject(printYaml({ ...given, environments }), [])
      const file = firstRecords(project).find(({ path }) => path === "project.yaml")!
      expect(Result.getOrThrow(parseYaml(file.content))).toMatchObject({ environments })
    }))

  it.effect("takes only a named remote for init and keeps push out of the project record", () =>
    Effect.gen(function*() {
      const remotes = ["origin", "upstream"]
      for (const choice of [undefined, "none", "upstream"]) {
        const { project, push } = yield* readFirstProject(printYaml({ ...given, push: choice, custom: { push: true } }), remotes)
        expect(push).toBe(choice ?? "none")
        const file = firstRecords(project).find(({ path }) => path === "project.yaml")!
        const saved = Result.getOrThrow(parseYaml(file.content))
        expect(saved).not.toHaveProperty("push")
        expect(saved).toMatchObject({ custom: { push: true } })
      }
      for (const push of ["nowhere", null, true, ["origin"]]) {
        const error = yield* Effect.flip(readFirstProject(printYaml({ ...given, push }), remotes))
        expect(error).toMatchObject({ rule: "record-schema", satisfy: expect.stringContaining("origin, upstream") })
      }
    }))

  test("starts a project, and what it wrote has no problem", { files }, (init, world, records) =>
    Effect.gen(function*() {
      writeFileSync(join(world.project, "README.md"), "Not committed\n")
      const answer = yield* init({ apart: true, args: ["--json"] })
      expect(answer).toMatchObject({ exitCode: 0, stderr: "" })
      const { missing, project, written } = JSON.parse(answer.stdout)
      expect(project).toBe("facturas")
      expect(written).toHaveLength(4)
      expect(written[1]).toMatch(/: the project, (one line|\d+ lines) and the one of the infrastructure, one milestone, and what is done when a credential leaks/)
      expect(missing.join("\n")).not.toContain("checks.full")

      // One commit of the base, with one file
      expect(yield* world.git("rev-parse", "HEAD~1")).toBe(world.base)
      expect(yield* world.git("show", "--format=%an", "--name-only", "HEAD")).toBe("Owner\n\nmstack.yaml")
      expect(yield* world.git("status", "--porcelain")).toBe("M README.md")
      const yaml = read(world.project, "mstack.yaml")
      expect(yaml).toContain("full: npm run test")
      expect(yaml).toContain("prepare: npm ci")
      expect(yaml).toContain("push: none")

      const controller = `${world.project}-controller`
      expect(read(controller, "controller.yaml")).toContain(`project: ${world.project}`)
      expect(read(controller, "CLAUDE.md")).toContain("mstack brief controller")
      expect(read(controller, "AGENTS.md")).toBe(read(controller, "CLAUDE.md"))
      expect(machineFile(world, "projects").projects).toEqual([{ name: "facturas", path: world.project, host: null, controller }])
      expect(machineFile(world, "accounts").used).toBeUndefined()

      yield* Effect.gen(function*() {
        const service = yield* Records
        expect(yield* service.check()).toEqual([])
        expect((yield* service.get("project")).value.header).toMatchObject({ rev: 1, name: "Facturas", lines: ["all", "infrastructure"], retention_days: 90, started_on: "2.0" })
        expect((yield* service.get("milestones")).value.header.milestones).toMatchObject([{ id: "m1", state: "open", done_when: [given.reality_test] }])
        expect(emptyParts((yield* service.get("runbook", "leak")).value)).toEqual([])
      }).pipe(Effect.provide(records))
      expect(existsSync(join(world.project, ".mstack/records/project.yaml"))).toBe(true)
      // Nothing of mstack in the product
      expect(readdirSync(world.project).filter((name) => /CLAUDE|AGENTS/.test(name))).toEqual([])

      expect((yield* init()).stderr).toContain("refused: has-mstack\n")
    }))

  for (const [name, scripts, checks, untold] of [
    ["with no scripts gets both to fill in, and is told of both", {}, { full: expect.stringContaining("write it in checks.full") }, ["checks.quick", "checks.full"]],
    ["with a script for each gets them", { check: "x", "check:quick": "y" }, { quick: "npm run check:quick", full: "npm run check" }, []],
    ["with only the full ones is told of the quick ones", { test: "x" }, { full: "npm run test" }, ["checks.quick"]],
    ["with only the quick ones is told of the full ones", { "test:quick": "x" }, { quick: "npm run test:quick", full: expect.stringContaining("exit 1") }, ["checks.full"]]
  ] as const) {
    test(`a project ${name}`, { files: { "package.json": JSON.stringify({ scripts }) } }, (init, world) =>
      Effect.gen(function*() {
        const { missing } = JSON.parse((yield* init({ args: ["--json"] })).stdout) as { missing: ReadonlyArray<string> }
        expect(missing.flatMap((line) => /checks\.\w+/.exec(line) ?? [])).toEqual(untold)
        const text = read(world.project, "mstack.yaml")
        expect(text).toMatch(/^checks:\n {2}quick: .+\n {2}full: /m)
        const { quick, full } = Result.getOrThrow(readYamlFile(yamlFiles.mstack, text)).checks
        expect({ ...(quick === undefined ? {} : { quick }), full }).toEqual(checks)
      }))
  }

  test("is done whole when it is called again after it was stopped", {}, (init, world) =>
    Effect.gen(function*() {
      const first = yield* init()
      expect(first.exitCode).toBe(0)
      // As it was before its last step
      yield* world.git("reset", "--quiet", "--hard", world.base)
      const again = yield* init({ text: printYaml({ ...given, goal: "Otra" }) })
      expect(again).toEqual({ ...first, stdout: again.stdout })
      expect(again.exitCode).toBe(0)
      expect(read(world.project, ".mstack/records/project.yaml")).toContain("goal: Otra")
      expect(machineFile(world, "projects").projects).toHaveLength(1)
      expect(read(world.project, ".git/info/exclude").match(/^\.mstack\/$/gm)).toHaveLength(1)
      expect(yield* world.git("rev-list", "--count", "mstack/records")).toBe("1")
    }))

  const repository = (world: World, name: string, hasCommit: boolean) =>
    Effect.gen(function*() {
      const git = yield* Git
      const folder = join(world.root, name)
      mkdirSync(folder)
      yield* git.run(folder, ["init", "--quiet", "--initial-branch=main"])
      writeFileSync(join(folder, "notes.txt"), "mine")
      if (hasCommit) yield* git.run(folder, ["-c", "user.name=Owner", "-c", "user.email=o@example.com", "commit", "--quiet", "--allow-empty", "-m", "Start"])
      return folder
    })

  // Each one waits for its own processes most of the time, so they go at once
  for (const [name, hasCommit] of [["with commits", true], ["with no commit yet", false]] as const) {
    for (const moment of ["before", "after"] as const) {
      test(`is done whole when it was killed ${moment} each thing that it does with git, in a repository ${name}`, {}, (init, world) =>
        Effect.gen(function*() {
          const git = yield* Git
          const calls = yield* killedAtEach(world.root, world.env, moment, (env, at) =>
            Effect.gen(function*() {
              const folder = yield* repository(world, `one-${at}`, hasCommit)
              const text = printYaml({ ...given, name: `One ${at}` })
              const { exitCode } = yield* init({ apart: true, cwd: folder, text, env })
              const again = yield* init({ cwd: folder, text })
              // Only one that was killed when it had done everything is there already
              const isWhole = exitCode === 0 || (moment === "after" && again.stderr.includes("refused: has-mstack\n"))
              expect(again.exitCode).toBe(isWhole ? 1 : 0)
              expect(yield* git.listFiles(folder, "HEAD")).toEqual(["mstack.yaml"])
              expect(yield* git.dirtyFiles(folder)).toEqual(["notes.txt"])
              expect(read(folder, ".mstack/records/project.yaml")).toContain(`name: One ${at}`)
              expect(machineFile(world, "projects").projects.filter(({ path }: { path: string }) => path === folder)).toHaveLength(1)
              return exitCode !== 0
            }))
          // The commit, the branch and the folder of the records, and the commit and the branch of the base
          expect(calls).toBe(hasCommit ? 5 : 6)
        }), { timeout: 180_000, concurrent: true })
    }
  }

  /** As a git that was killed while it brought the commit to the folder leaves it. */
  const leftBehind = (name: string, change: (text: string) => string, body: (answer: { readonly exitCode: number; readonly stdout: string; readonly stderr: string }, left: string, world: World) => Effect.Effect<void, unknown, Git>) =>
    test(name, { files }, (init, world) =>
      Effect.gen(function*() {
        yield* init()
        const left = change(read(world.project, "mstack.yaml"))
        yield* world.git("reset", "--quiet", "--hard", world.base)
        writeFileSync(join(world.project, "mstack.yaml"), left)
        yield* body(yield* init(), left, world)
      }))
  leftBehind("goes on from an `mstack.yaml` that has only its start", (text) => text.slice(0, 40), ({ exitCode }, left, world) =>
    Effect.gen(function*() {
      expect(exitCode).toBe(0)
      expect(yield* world.git("show", "HEAD:mstack.yaml")).toContain("full: npm run test")
      expect(yield* world.git("status", "--porcelain")).toBe("")
    }))
  leftBehind("keeps what somebody changed in it meanwhile", (text) => text.replace("timeout_minutes: 20", "timeout_minutes: 21"), ({ exitCode }, left, world) =>
    Effect.gen(function*() {
      expect(exitCode).toBe(0)
      expect(`${yield* world.git("show", "HEAD:mstack.yaml")}\n`).toBe(left)
      expect(yield* world.git("status", "--porcelain")).toBe("")
    }))
  leftBehind("a resumed init keeps other edits but needs the owner's choice again to push", (text) =>
    text.replace("push: none", "push: origin").replace("timeout_minutes: 20", "timeout_minutes: 21"), ({ exitCode }, left, world) =>
    Effect.gen(function*() {
      expect(exitCode).toBe(0)
      expect(left).toContain("push: origin")
      expect(`${yield* world.git("show", "HEAD:mstack.yaml")}\n`).toBe(left.replace("push: origin", "push: none"))
    }))
  leftBehind("says that the keys have to be test keys when it finds a `serve`", (text) => `${text}serve: { command: npm start, ready: { path: / } }\n`, ({ exitCode, stdout }) =>
    Effect.sync(() => {
      expect(exitCode).toBe(0)
      expect(stdout).toContain("have to be test keys")
    }))
  leftBehind("refuses one that somebody broke, and leaves it there", (text) => text.replace("timeout_minutes: 20", "timeout_minutes: many"), ({ exitCode, stderr }, left, world) =>
    Effect.gen(function*() {
      expect(exitCode).toBe(1)
      expect(stderr).toContain("refused: has-mstack\n")
      expect(stderr).toContain("in no commit")
      expect(read(world.project, "mstack.yaml")).toBe(left)
      expect(yield* world.git("rev-parse", "HEAD")).toBe(world.base)
    }))

  for (const [choice, input] of [["without push", given], ["with push: none", { ...given, push: "none" }]] as const) {
    test(`keeps the records local ${choice} even when origin exists`, {}, (init, world) =>
      Effect.gen(function*() {
        const remote = join(world.root, "remote.git")
        yield* world.git("init", "--quiet", "--bare", remote)
        yield* world.git("remote", "add", "origin", remote)
        const { exitCode, stdout } = yield* init({ text: printYaml(input), args: ["--json"] })
        expect(exitCode).toBe(0)
        expect(JSON.parse(stdout).missing).toContain("mstack.yaml, merge.push: nothing is pushed to origin until the owner names a remote here")
        expect(Result.getOrThrow(parseYaml(read(world.project, "mstack.yaml")))).toMatchObject({ merge: { push: "none" } })
        expect(Result.getOrThrow(parseYaml(read(world.project, ".mstack/records/project.yaml")))).not.toHaveProperty("push")
        expect(existsSync(join(world.project, ".mstack/logs/push-records.log"))).toBe(false)
        expect(yield* (yield* Git).resolve(remote, "refs/heads/mstack/records")).toBeUndefined()
      }))
  }

  test("sends the branch of the records to origin with push: origin", {}, (init, world) =>
    Effect.gen(function*() {
      const git = yield* Git
      const remote = join(world.root, "remote.git")
      yield* world.git("init", "--quiet", "--bare", remote)
      yield* world.git("remote", "add", "origin", remote)
      const { exitCode, stdout } = yield* init({ text: printYaml({ ...given, push: "origin" }) })
      expect(exitCode).toBe(0)
      expect(stdout).not.toContain("nothing is pushed")
      expect(Result.getOrThrow(parseYaml(read(world.project, "mstack.yaml")))).toMatchObject({ merge: { push: "origin" } })
      expect(Result.getOrThrow(parseYaml(read(world.project, ".mstack/records/project.yaml")))).not.toHaveProperty("push")
      const ours = yield* world.git("rev-parse", "mstack/records")
      yield* Effect.repeat(Effect.andThen(Effect.sleep("20 millis"), git.resolve(remote, "refs/heads/mstack/records")), { until: (theirs) => theirs === ours })
    }))

  test("starts fresh records and leaves the old mstack folder unchanged", {
    files: { "mstack/charter.md": "# Charter\n", "mstack/requests/dates.md": "Fix the dates\n" }
  }, (init, world) =>
    Effect.gen(function*() {
      const old = join(world.project, "mstack")
      const before = snapshot(old)
      expect(yield* init()).toMatchObject({ exitCode: 0, stderr: "" })
      expect(snapshot(old)).toEqual(before)
      expect(read(world.project, ".mstack/records/project.yaml")).toContain(given.goal)
      expect(yield* world.git("ls-tree", "-r", "--name-only", "mstack/records", "--", "requests")).toBe("")
    }))

  test("works in a repository with no commit yet", {}, (init, world) =>
    Effect.gen(function*() {
      const git = yield* Git
      const empty = join(world.root, "new")
      mkdirSync(empty)
      yield* git.run(empty, ["init", "--quiet", "--initial-branch=main"])
      writeFileSync(join(empty, "notes.txt"), "mine")
      expect(yield* init({ cwd: empty })).toMatchObject({ exitCode: 0 })
      expect(yield* git.run(empty, ["ls-tree", "--name-only", "HEAD"])).toBe("mstack.yaml\n")
      expect(yield* git.dirtyFiles(empty)).toEqual(["notes.txt"])
    }))

  test("takes the project of --project from any folder and uses the remote the owner named", {}, (init, world) =>
    Effect.gen(function*() {
      yield* world.git("remote", "add", "origin", join(world.root, "nowhere"))
      yield* world.git("remote", "add", "upstream", join(world.root, "elsewhere"))
      expect(yield* init({ cwd: world.root, args: ["--project", world.project], text: printYaml({ ...given, push: "upstream" }) })).toMatchObject({ exitCode: 0 })
      expect(read(world.project, "mstack.yaml")).toContain("push: upstream")
      expect(read(world.project, "mstack.yaml")).toContain("does not say yet how this project is checked")
    }))

  test("keeps the folder where the controller's chat is already", {}, (init, world) =>
    Effect.gen(function*() {
      const mine = join(world.root, "chat")
      mkdirSync(mine)
      writeFileSync(join(mine, "controller.yaml"), printYaml({ format: "2.0", project: world.project, host: null }))
      writeFileSync(join(mine, "CLAUDE.md"), "Mine\n")
      expect(yield* init({ cwd: mine, caller: "chat:claude=1" })).toMatchObject({ exitCode: 0 })
      expect(read(mine, "CLAUDE.md")).toMatch(/^Mine\n\nAt the start/)
      expect(machineFile(world, "projects").projects[0].controller).toBe(mine)
      expect(existsSync(`${world.project}-controller`)).toBe(false)
    }))

  test("keeps the folder that `projects.yaml` has, though it is called from the chat of another one", {}, (init, world) =>
    Effect.gen(function*() {
      const chat = (name: string) => {
        const folder = join(world.root, name)
        mkdirSync(folder)
        writeFileSync(join(folder, "controller.yaml"), printYaml({ format: "2.0", project: world.project, host: null }))
        return folder
      }
      const [known, other] = [chat("chat uno"), chat("chat dos")]
      writeFileSync(join(world.mstackHome, "projects.yaml"), printYaml({
        format: "2.0",
        projects: [{ name: "facturas", path: world.project, host: null, controller: known }]
      }))
      expect(yield* init({ cwd: other })).toMatchObject({ exitCode: 0 })
      expect(machineFile(world, "projects").projects).toEqual([{ name: "facturas", path: world.project, host: null, controller: known }])
      expect(existsSync(join(known, "CLAUDE.md"))).toBe(true)
      expect(existsSync(join(other, "CLAUDE.md"))).toBe(false)
    }))

  test("makes another folder beside one that is of somebody", {}, (init, world) =>
    Effect.gen(function*() {
      mkdirSync(`${world.project}-controller`)
      writeFileSync(join(`${world.project}-controller`, "notes.md"), "Mine\n")
      yield* init()
      expect(machineFile(world, "projects").projects[0].controller).toBe(`${world.project}-controller-2`)
      expect(readdirSync(`${world.project}-controller`)).toEqual(["notes.md"])
    }))

  const others = (world: World) =>
    writeFileSync(join(world.mstackHome, "projects.yaml"), printYaml({
      format: "2.0",
      projects: ["otro", "facturas"].map((name) => ({ name, path: `/${name}`, host: null, controller: null }))
    }))

  test("takes the account that the others use when only one may work, and says it", {
    accounts: { used: { otro: { plan: "plan-2" }, facturas: { plan: "plan-2" } } }
  }, (init, world) =>
    Effect.gen(function*() {
      others(world)
      const { exitCode, stdout } = yield* init()
      expect(exitCode).toBe(0)
      expect(stdout).toMatch(/^facturas-2\n/)
      expect(stdout.split("\n").filter((line) => line.includes("plan-2"))).toHaveLength(1)
      expect(machineFile(world, "accounts").used["facturas-2"]).toEqual({ plan: "plan-2" })
      expect(machineFile(world, "projects").projects).toHaveLength(3)
    }))

  test("keeps the pool default instead of taking another project's account after a lift", {
    accounts: {
      used: { otro: { plan: "plan-2" }, facturas: { plan: "plan-2" } },
      several: { plan: { words: "Usa ambas", day: "2026-12-28" } }
    }
  }, (init, world) =>
    Effect.gen(function*() {
      others(world)
      const { exitCode, stdout } = yield* init()
      expect(exitCode).toBe(0)
      expect(stdout).toMatch(/^facturas-2\n/)
      expect(stdout).not.toContain("plan-2")
      expect(machineFile(world, "accounts").used).toEqual({ otro: { plan: "plan-2" }, facturas: { plan: "plan-2" } })
    }))

  test("gives the general CTO the first model of the first pool when nobody chose one", {
    accounts: { pools: { spare: { account: "key-1", projects: "all" } } }
  }, (init, world) =>
    Effect.gen(function*() {
      const { roles: _, ...text } = given
      const { stdout } = yield* init({ text: printYaml(text) })
      expect(stdout.split("\n").filter((line) => line.includes("starts with model-a, of the pool spare"))).toHaveLength(1)
      expect(read(world.project, ".mstack/records/project.yaml")).toContain("model: model-a")
    }))

  test("or the one that its provider says to start with", {
    accounts: { pools: { spare: { account: "key-1", projects: "all" } } },
    providers: machine.providers.providers.map((one) => ({ ...one, starts_with: "model-b" }))
  }, (init) =>
    Effect.gen(function*() {
      const { roles: _, ...text } = given
      const { stdout } = yield* init({ text: printYaml(text) })
      expect(stdout).toContain("starts with model-b, of the pool spare")
    }))

  test("two at the same time in two projects lose nothing of each other", {}, (init, world) =>
    Effect.gen(function*() {
      const git = yield* Git
      const all = ["one", "two", "three"]
      for (const name of all) {
        mkdirSync(join(world.root, name))
        yield* git.run(join(world.root, name), ["init", "--quiet"])
      }
      const answers = yield* Effect.forEach(all, (name) => init({ apart: true, cwd: join(world.root, name), text: printYaml({ ...given, name }) }), { concurrency: "unbounded" })
      expect(answers.map(({ exitCode }) => exitCode)).toEqual([0, 0, 0])
      expect(machineFile(world, "projects").projects.map(({ name }: { name: string }) => name).sort()).toEqual([...all].sort())
    }))
})

describe("init is refused", () => {
  test("not-yours: in the project of another chat, whatever folder of it is named", {}, (init, world) =>
    Effect.gen(function*() {
      const folder = join(world.home, "la de otro")
      mkdirSync(join(world.project, "sub"), { recursive: true })
      mkdirSync(folder, { recursive: true })
      writeFileSync(join(folder, "controller.yaml"), printYaml({ format: "2.0", project: world.project, host: null, chat: { tool: "claude", id: "chat-1" } }))
      writeFileSync(join(world.mstackHome, "projects.yaml"), printYaml({ format: "2.0", projects: [{ name: "facturas", path: world.project, host: null, controller: folder }] }))
      const caller = "chat:claude=chat-2"
      for (const how of [{ cwd: world.project }, { cwd: join(world.project, "sub") }, { cwd: world.home, args: ["--project", join(world.project, "sub")] }]) {
        const { exitCode, stderr } = yield* init({ caller, ...how })
        expect({ how, exitCode }).toEqual({ how, exitCode: 1 })
        expect(stderr).toContain(`refused: not-yours\nThis chat is not the controller of facturas, whose folder is ${folder}`)
      }
      expect(yield* world.git("rev-parse", "HEAD")).toBe(world.base)
      expect(yield* init({ caller: "chat:claude=chat-1" })).toMatchObject({ exitCode: 0, stderr: "" })
    }))

  test("not again: the chat that started it, and that is not registered yet, may repeat it", {}, (init, world) =>
    Effect.gen(function*() {
      const caller = "chat:claude=chat-1"
      expect((yield* init({ caller })).exitCode).toBe(0)
      // As one that was stopped before its last step
      yield* world.git("reset", "-q", "--hard", "HEAD~1")
      expect(yield* init({ caller })).toMatchObject({ exitCode: 0, stderr: "" })
    }))

  const no = (rule: string, name: string, setting: Setting, more: Parameters<Init>[0] = {}) =>
    test(`${rule}: ${name}`, setting, (init, world) =>
      Effect.gen(function*() {
        const answer = yield* init(more)
        expect(answer).toMatchObject({ exitCode: 1, stdout: "" })
        expect(answer.stderr).toContain(`refused: ${rule}\n`)
        // And nothing was written
        expect(yield* world.git("rev-parse", "HEAD")).toBe(world.base)
        if (setting.bare !== false) {
          expect(existsSync(join(world.project, ".mstack"))).toBe(false)
          expect(existsSync(join(world.mstackHome, "projects.yaml"))).toBe(false)
          expect(existsSync(`${world.project}-controller`)).toBe(false)
        }
      }))
  const written = (change: object) => ({ text: printYaml({ ...given, ...change }) })

  no("has-mstack", "it is there", { bare: false })
  no("temporary-folder", "inside the one of the system", { inside: undefined as never })
  test("temporary-folder: the home of mstack is inside one", {}, (init, world) =>
    Effect.gen(function*() {
      const home = yield* (yield* Files).temporaryFolder("mstack home ")
      const { exitCode, stderr } = yield* init({ env: { ...world.env, HOME: home } })
      expect(exitCode).toBe(1)
      expect(stderr).toContain("refused: temporary-folder\n")
      expect(stderr).toContain(join(home, ".mstack"))
      expect(readdirSync(home)).toEqual([])
      expect(existsSync(join(world.project, ".mstack"))).toBe(false)
    }))
  test("has-mstack: an `mstack.yaml` that somebody wrote, in no commit", {}, (init, world) =>
    Effect.gen(function*() {
      writeFileSync(join(world.project, "mstack.yaml"), "mine")
      const { exitCode, stderr } = yield* init()
      expect(exitCode).toBe(1)
      expect(stderr).toContain("refused: has-mstack\n")
      expect(stderr).toContain("in no commit")
      expect(read(world.project, "mstack.yaml")).toBe("mine")
      expect(existsSync(join(world.project, ".mstack"))).toBe(false)
    }))
  test("has-mstack: in a clone, and it says what makes the branch of the records", { bare: false }, (init, world) =>
    Effect.gen(function*() {
      const git = yield* Git
      const clone = join(world.root, "clone")
      yield* git.run(world.root, ["clone", "--quiet", world.project, clone])
      const { stderr } = yield* init({ cwd: clone })
      const [, command = ""] = /`git (branch [^`]+)`/.exec(stderr) ?? []
      yield* git.run(clone, command.split(" "))
      expect(yield* git.resolve(clone, "refs/heads/mstack/records")).toBe(yield* world.git("rev-parse", "mstack/records"))
    }))
  no("yaml", "a text that is not YAML", {}, { text: "name: [\n" })
  test("record-schema: push: nowhere names the available remotes and writes nothing", {}, (init, world) =>
    Effect.gen(function*() {
      for (const name of ["origin", "upstream"]) yield* world.git("remote", "add", name, join(world.root, name))
      const before = snapshot(world.project)
      const accounts = read(world.mstackHome, "accounts.yaml")
      const answer = yield* init(written({ push: "nowhere" }))
      expect(answer).toMatchObject({ exitCode: 1, stdout: "" })
      expect(answer.stderr).toContain("refused: record-schema\n")
      expect(answer.stderr).toContain("origin, upstream")
      expect(snapshot(world.project)).toEqual(before)
      expect(read(world.mstackHome, "accounts.yaml")).toBe(accounts)
      expect(existsSync(join(world.mstackHome, "projects.yaml"))).toBe(false)
      expect(existsSync(`${world.project}-controller`)).toBe(false)
    }))
  no("record-schema", "a level that does not exist", {}, written({ level: "big" }))
  no("record-schema", "no text at all", {}, { text: "hello" })
  no("record-schema", "a name that no command can take", {}, written({ name: "¿?" }))
  no("record-schema", "nobody chose the model of the general CTO, and its pool does not say them", {}, written({ roles: {} }))
  no("project-role-line", "a row of a line that is not there", {}, written({ roles: { ...given.roles, "writer/web": given.roles["general-cto"] } }))
  no("outside-table", "a pool that is not open", {}, written({ roles: { "general-cto": { ...given.roles["general-cto"], pool: "ghost" } } }))
  const twice = (active_accounts: number | null, identity?: string): Setting => ({
    providers: machine.providers.providers.map((one) => one.id === "keys" ? { ...one, active_accounts } : one),
    accounts: {
      accounts: machine.accounts.accounts.map((one) => one.provider === "keys" && identity !== undefined ? { ...one, identity } : one),
      pools: { spare: { account: "key-1", projects: "all" }, other: { account: "key-2", projects: "all" } }
    }
  })
  const inSpare = { "general-cto": { model: "model-a", effort: "high", pool: "spare" } }
  no("same-identity", "one account that is there twice", twice(null, "b***@example.com"), written({ roles: inSpare }))
  no("same-identity", "and nobody chose the model", twice(null, "b***@example.com"), written({ roles: {} }))
  no("too-many-accounts", "its pools use two where one is allowed", twice(1), written({ roles: inSpare }))
  no("too-many-accounts", "and nobody chose the model", twice(1), written({ roles: {} }))
  const alone = twice(1)
  no("too-many-accounts", "in pools that no row names", { ...alone, accounts: { ...alone.accounts, pools: { ...alone.accounts!.pools, main: { account: "plan-1", projects: "all" } } } }, written({}))
  no("no-account", "none is open for it", { accounts: { pools: { main: { account: "plan-1", projects: ["otro"] } } } })
  no("no-key", "a key in the text", {}, written({ goal: `sk-ant-${"a1B2".repeat(12)}` }))

  it("each of its refusals is in its contract", () => {
    const { refusals } = program.contract.forms["only"]!
    const all = ["temporary-folder", "outside-table", "model-without-price", "same-identity", "too-many-accounts", "reviewer-other-model"]
    expect(all.filter((rule) => !refusals.includes(rule))).toEqual([])
  })
  no("model-without-price", "with a key", { accounts: twice(null).accounts! }, written({ roles: { "general-cto": { ...inSpare["general-cto"], model: "model-z" } } }))
  no("reviewer-other-model", "the writer's", {}, written({
    roles: { ...given.roles, writer: { model: "model-a", effort: "high", pool: "main" }, reviewer: { model: "model-a", effort: "high", pool: "main" } }
  }))

  test("wrong use: another name, or no branch", {}, (init, world) =>
    Effect.gen(function*() {
      const { exitCode, stderr } = yield* init({ args: ["--project", "nobody"] })
      expect(exitCode).toBe(2)
      expect(stderr).toContain("there is no project `nobody`")
      yield* world.git("checkout", "--quiet", "--detach")
      expect(yield* init()).toMatchObject({ exitCode: 2 })
    }))

  // The worlds of the others are inside this repository
  test("wrong use: a folder with no repository", { inside: undefined as never }, (init, world) =>
    Effect.gen(function*() {
      const { exitCode, stderr } = yield* init({ cwd: world.home })
      expect(exitCode).toBe(2)
      expect(stderr).toContain("git init")
    }))
})
