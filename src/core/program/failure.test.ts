import { layer } from "@effect/vitest"
import { Cause, Deferred, Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { spawn, spawnSync } from "node:child_process"
import { once } from "node:events"
import { chmodSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import { afterAll, beforeAll, describe, expect, vi } from "vitest"
import { layer as layerFiles } from "../../platform/files.ts"
import { CallLog } from "../services/call-log.ts"
import type { EndedCall } from "../services/call-log.ts"
import { MachineStore, Store } from "../services/store.ts"
import { machineIn, storeIn } from "../state/fixtures/project.ts"
import { failureOf, framesOf } from "./failure.ts"
import { planted } from "./fixtures/breaks.ts"
import sample from "./fixtures/sample.ts"
import { command } from "./shell.ts"

// What each call leaves, with the bundle that `build.mjs` makes, run as a process, and the stores of A2 in files.

const repository = fileURLToPath(new URL("../../../", import.meta.url))
let root: string
let next = 0
const dist = () => join(root, "package", "dist")

/** The bundle of this repository with two programs more. */
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "mstack failures ")))
  const at = join(root, "package")
  mkdirSync(at)
  for (const name of ["src", "package.json", "build.mjs", "settings.yaml"]) cpSync(join(repository, name), join(at, name), { recursive: true })
  symlinkSync(realpathSync(join(repository, "node_modules")), join(at, "node_modules"))
  for (const name of ["sample", "breaks"]) {
    writeFileSync(join(at, "src", "programs", `${name}.ts`), `export { default } from "../core/program/fixtures/${name}.ts"\n`)
  }
  // The build takes the programs that have a contract
  const registry = join(at, "src", "core", "program", "contracts")
  renameSync(join(registry, "index.ts"), join(registry, "real.ts"))
  writeFileSync(join(registry, "index.ts"), `import { contracts as real } from "./real.ts"
import { sampleContract } from "../fixtures/sample.ts"
export const contracts = [...real, sampleContract, { ...sampleContract, name: "breaks" }]
export const wholeNames = contracts.map(({ name }) => name)
`)
  const { status, stderr } = spawnSync(process.execPath, [join(at, "build.mjs")], { encoding: "utf8" })
  if (status !== 0) throw new Error(stderr)
})
afterAll(() => rmSync(root, { recursive: true, force: true }))

/** A computer with one project, as `placeIn` has it. */
const newComputer = () => {
  const at = join(root, `computer ${next += 1}`)
  const project = join(at, "project")
  mkdirSync(project, { recursive: true })
  mkdirSync(join(at, "home"))
  writeFileSync(join(project, "mstack.yaml"), "format: \"2.0\"\n")
  const env = { PATH: process.env["PATH"], HOME: join(at, "home"), SAMPLE_FILE: join(at, "lines") }
  const mstack = (args: ReadonlyArray<string>, cwd = project) => {
    const { status, stderr, stdout } = spawnSync(process.execPath, [join(dist(), "mstack.mjs"), ...args], {
      cwd,
      env,
      input: "",
      encoding: "utf8",
      // One that never ends has to fail its test, and SIGTERM does not end it
      timeout: 20_000,
      killSignal: "SIGKILL"
    })
    return { code: status, out: stdout, err: stderr }
  }
  const start = (args: ReadonlyArray<string>) =>
    spawn(process.execPath, [join(dist(), "mstack.mjs"), ...args], {
      cwd: project, env, stdio: ["ignore", "pipe", "ignore"], timeout: 20_000, killSignal: "SIGKILL"
    })
  return { at, mstack, start, state: join(project, ".mstack", "state"), mstackHome: join(at, "home", ".mstack") }
}

const kept = (at: string) =>
  Effect.flatMap(Store, (store) => Effect.all({ calls: store.rows("call"), failures: store.rows("failure") })).pipe(
    Effect.provide(storeIn(at), { local: true })
  )
const keptByMachine = (at: string) =>
  Effect.flatMap(MachineStore, (store) => Effect.all({ calls: store.rows("call"), failures: store.rows("failure") })).pipe(
    Effect.provide(machineIn(at), { local: true })
  )
const contentsOf = (folder: string) =>
  readdirSync(folder, { recursive: true, withFileTypes: true }).filter((one) => one.isFile())
    .map((one) => readFileSync(join(one.parentPath, one.name), "latin1")).join("\n")

const id = "0b5f3c52-6f6d-4f0e-9a39-6d737461636b"
const notKept = "mstack: the time of this call was not kept\n"

/** In this process, with what it writes on standard error. */
const here = <E, R>(call: Effect.Effect<number, E, R>) =>
  Effect.suspend(() => {
    const streams = [process.stdout, process.stderr].map((stream) =>
      vi.spyOn(stream, "write").mockImplementation((...args: ReadonlyArray<unknown>) => {
        ;(args.at(-1) as () => void)()
        return true
      })
    )
    return call.pipe(
      Effect.map((code) => ({ code, err: streams[1]!.mock.calls.map(([text]) => String(text)).join("") })),
      Effect.ensuring(Effect.sync(() => streams.forEach((one) => one.mockRestore())))
    )
  })

layer(layerFiles)("what a call leaves", (it) => {
  it.effect("the same fingerprint when it breaks twice in one place, and another one in another place", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      for (const how of ["here", "here", "here-later", "there"]) expect(mstack(["breaks", how]).code).toBe(3)
      const { calls, failures } = yield* kept(at)
      expect(calls).toHaveLength(4)
      for (const { exit_code, seconds } of calls) {
        expect(exit_code).toBe(3)
        expect(seconds).toBeGreaterThan(0)
      }
      expect(failures.map(({ class: its, count, program }) => ({ class: its, count, program })).sort((a, b) => a.count - b.count)).toEqual([
        { class: "TypeError", count: 1, program: "breaks" },
        { class: "TypeError", count: 3, program: "breaks" }
      ])
      // Only where it broke: the bundle also has Effect inside, that is somebody else's code
      for (const { frames } of failures) expect(frames).toEqual([expect.stringMatching(/^dist\/breaks\.mjs:\d+:\d+$/)])
    }))

  it.effect("the class and the place of what is not there, and nothing of its text", () =>
    Effect.gen(function*() {
      const { at, mstack, mstackHome, state } = newComputer()
      for (const how of ["here", "unavailable", "foreign"]) {
        const { code, err } = mstack(["breaks", how])
        expect(code).toBe(3)
        expect(err).toContain(planted)
      }
      const { failures } = yield* kept(at)
      expect(failures.map((one) => one.class).sort()).toEqual(["TypeError", "Unavailable", "Unknown"])
      for (const { frames } of failures) expect(frames[0]).toMatch(/^dist\/breaks\.mjs:/)
      // The whole files, with what SQLite has not moved yet, and not only the columns
      for (const folder of [state, mstackHome]) {
        const all = existsSync(folder) ? contentsOf(folder) : ""
        for (const text of [planted, "sk-planted", "somebody", at]) expect(all).not.toContain(text)
      }
    }))

  for (const how of ["disguised", "edited"]) {
    it.effect(`no place that its message says, though it is one of mstack: ${how}`, () =>
      Effect.gen(function*() {
        const { at, mstack } = newComputer()
        const { err } = mstack(["breaks", how])
        const said = framesOf(err.slice(err.indexOf(planted)).split("\n")[1]!, dist())
        expect(said).toEqual([expect.stringMatching(/^dist\/breaks\.mjs:/)])
        const [failure] = (yield* kept(at)).failures
        expect(failure).toMatchObject({ class: "RangeError", frames: expect.arrayContaining([expect.stringMatching(/^dist\/breaks\.mjs:/)]) })
        expect(failure!.frames).not.toContain(said[0])
      }))
  }

  it.effect("what breaks where nothing waits for it: a timer, an event and a promise", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      for (const how of ["in-timer", "in-timer", "in-event", "in-rejection"]) {
        const { code, err } = mstack(["breaks", how])
        expect(code).toBe(3)
        expect(err.split("mstack breaks: a fault of mstack: ")).toHaveLength(2)
        expect(err).toContain(planted)
      }
      const { calls, failures } = yield* kept(at)
      expect(calls.map((one) => one.exit_code)).toEqual([3, 3, 3, 3])
      expect(failures.map((one) => [one.class, one.count]).sort()).toEqual([["RangeError", 1], ["SyntaxError", 1], ["TypeError", 2]])
      for (const { frames } of failures) expect(frames[0]).toMatch(/^dist\/breaks\.mjs:/)
    }))

  it.effect("what breaks while the work is in a part that cannot be interrupted, and does not wait for it", () =>
    Effect.gen(function*() {
      const { at, mstack, start } = newComputer()
      const { code, err } = mstack(["breaks", "in-acquire"])
      expect(code).toBe(3)
      expect(err).toContain(`mstack breaks: a fault of mstack: TypeError: ${planted}`)
      const child = start(["breaks", "when-stopped"])
      const ended = once(child, "exit")
      yield* Effect.promise(() => once(child.stdout, "data"))
      child.kill("SIGTERM")
      expect(yield* Effect.promise(() => ended)).toEqual([3, null])
      const { calls, failures } = yield* kept(at)
      expect(calls.map((one) => one.exit_code)).toEqual([3, 3])
      expect(failures).toMatchObject([{ class: "TypeError", count: 2 }])
    }))

  it.effect("what the work had to put away: told at once when something breaks, and waited for when it is a signal", () =>
    Effect.gen(function*() {
      const { mstack, start } = newComputer()
      expect(mstack(["breaks", "in-use"])).toMatchObject({ code: 3, out: "put away\n" })
      const child = start(["breaks", "slow-to-stop"])
      const ended = once(child, "close")
      let out = ""
      child.stdout.on("data", (some) => {
        out += String(some)
        if (out === "ready\n") child.kill("SIGTERM")
      })
      expect(yield* Effect.promise(() => ended)).toEqual([3, null])
      expect(out).toBe("ready\nput away\n")
    }))

  it.effect("nothing, when its store never answers: it is said, and the call ends", () =>
    Effect.gen(function*() {
      const asked = yield* Deferred.make<void>()
      const calls = Layer.succeed(CallLog, {
        find: () => Effect.undefined,
        keep: () => Effect.void,
        end: () => Effect.andThen(Deferred.succeed(asked, undefined), Effect.never)
      })
      const call = yield* Effect.forkChild(here(command(sample, { args: ["end", "refused"], calls: async () => calls })))
      yield* Deferred.await(asked)
      yield* TestClock.adjust("10 seconds")
      const { code, err } = yield* Fiber.join(call)
      expect(code).toBe(1)
      expect(err.split("Give it one\n")[1]).toBe(notKept)
    }))

  it.effect("what breaks while its row is written: another row in its place, with what broke first", () =>
    Effect.gen(function*() {
      const listeners = () => ["uncaughtException", "unhandledRejection"].map((one) => process.rawListeners(one))
      const other = () => {}
      process.on("uncaughtException", other)
      const before = listeners()
      const ended: Array<EndedCall> = []
      const calls = Layer.succeed(CallLog, {
        find: () => Effect.undefined,
        keep: () => Effect.void,
        end: (call) => Effect.sync(() => {
          ended.push(call)
          for (const text of ["late", "later"]) process.emit("uncaughtException", new Error(text))
        })
      })
      const { code, err } = yield* here(command(sample, { args: ["nothing"], calls: async () => calls }))
      expect(code).toBe(3)
      expect(ended).toMatchObject([{ exit_code: 0, failure: null }, { exit_code: 3, failure: { class: "Error" } }])
      expect(ended[1]!.request_id).toBe(ended[0]!.request_id)
      expect(err).toMatch(/^mstack sample: a fault of mstack: Error: late\n/)
      expect(err).not.toContain("later")
      const after = listeners()
      process.off("uncaughtException", other)
      expect(after).toEqual(before)
    }))

  it.effect("what broke and is not an error, or cannot be read", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      expect(mstack(["breaks", "null"])).toEqual({ code: 3, out: "", err: "mstack breaks: a fault of mstack: Error: Unknown error: null\n" })
      expect(mstack(["breaks", "in-rejection-of-nothing"])).toEqual({
        code: 3, out: "", err: "mstack breaks: a fault of mstack: Error: Unknown error: undefined\n"
      })
      expect(mstack(["breaks", "unreadable"])).toEqual({
        code: 3, out: "", err: "mstack breaks: a fault of mstack, and what broke cannot be read\n"
      })
      const { calls, failures } = yield* kept(at)
      expect(calls.map((one) => one.exit_code)).toEqual([3, 3, 3])
      expect(failures.map((one) => [one.class, one.count]).sort()).toEqual([["TypeError", 1], ["Unknown", 2]])
    }))

  it.effect("the place of the error that Effect put inside its own", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      for (const how of ["in-promise", "in-promise", "in-another-promise"]) expect(mstack(["breaks", how]).code).toBe(3)
      const { failures } = yield* kept(at)
      expect(failures.map((one) => [one.class, one.count]).sort()).toEqual([["UnknownError", 1], ["UnknownError", 2]])
      for (const { frames } of failures) expect(frames).toEqual([expect.stringMatching(/^dist\/breaks\.mjs:/)])
    }))

  it.effect("no place in a file that is not in the list of the package, even with a source map of mstack", () =>
    Effect.sync(() => {
      const { err } = newComputer().mstack(["breaks", "here"])
      const line = err.split("\n").find((one) => one.includes("/dist/breaks.mjs:"))!
      for (const end of ["", ".map"]) cpSync(join(dist(), `breaks.mjs${end}`), join(dist(), `left.mjs${end}`))
      expect(framesOf(line, dist())).toHaveLength(1)
      expect(framesOf(line.replace("/breaks.mjs:", "/left.mjs:"), dist())).toEqual([])
    }))

  it.effect("a failure of what broke even when it cannot be read, with the places that can", () =>
    Effect.sync(() => {
      const { err } = newComputer().mstack(["breaks", "here"])
      const line = err.split("\n").find((one) => one.includes("/dist/breaks.mjs:"))!
      const breaks = { get: () => { throw new Error(planted) } }
      const error = (more: PropertyDescriptorMap) =>
        Object.defineProperties(new RangeError("it broke"), { stack: { value: `RangeError: it broke\n${line}` }, ...more })
      const of = (what: unknown) => {
        const { class: its, frames } = failureOf("breaks", Cause.die(what), dist())
        return [its, frames]
      }
      const places = framesOf(line, dist())
      expect(places).toHaveLength(1)
      expect(of(error({}))).toEqual(["RangeError", places])
      expect(of(error({ stack: breaks }))).toEqual(["RangeError", []])
      expect(of(error({ message: breaks }))).toEqual(["RangeError", places])
      expect(of(error({ message: { value: /it/ } }))).toEqual(["RangeError", places])
      expect(of(error({ name: breaks }))).toEqual(["Unknown", places])
      expect(of(error({ stack: { value: "" }, cause: breaks }))).toEqual(["RangeError", []])
      for (const what of [null, undefined, "it broke", Object.create(null)]) expect(of(what)).toEqual(["Unknown", []])
    }))

  it.effect("the time of the ones that ended in any other way, with no failure", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      for (const args of [["nothing"], ["end", "refused"], ["end", "misused"], ["end", "time"], ["nothing", "--colour"]]) mstack(["sample", ...args])
      const { calls, failures } = yield* kept(at)
      expect(calls.map((one) => one.exit_code).sort()).toEqual([0, 1, 2, 2, 4])
      for (const { failure, seconds } of calls) {
        expect(failure).toBeNull()
        expect(seconds).toBeGreaterThan(0)
      }
      expect(failures).toEqual([])
    }))

  it.effect("its result, when it was given an id", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      const add = () => mstack(["sample", "add", "--line", "a", "--request-id", id])
      const first = add()
      expect(first).toEqual({ code: 0, out: "{\"added\":\"a\"}\n", err: "" })
      expect(add()).toEqual(first)
      expect((yield* kept(at)).calls).toMatchObject([{ program: "sample add", exit_code: 0, output: "[{\"added\":\"a\"}]" }])
    }))

  it.effect("the row in the store of the computer, when there is no project", () =>
    Effect.gen(function*() {
      const { at, mstack } = newComputer()
      expect(mstack(["breaks", "here"], at).code).toBe(3)
      expect(yield* keptByMachine(at)).toMatchObject({ calls: [{ program: "breaks" }], failures: [{ class: "TypeError", count: 1 }] })
    }))
})

describe("a store that cannot be used changes no exit code", () => {
  const ways: ReadonlyArray<readonly [ReadonlyArray<string>, number]> = [
    [["sample", "nothing"], 0], [["sample", "end", "refused"], 1], [["sample", "end", "misused"], 2], [["breaks", "here"], 3], [["sample", "end", "time"], 4]
  ]
  const damage = (path: string) => {
    for (const beside of ["", "-wal", "-shm"]) writeFileSync(`${path}${beside}`, "not a store ".repeat(500))
  }

  layer(layerFiles)((it) => {
    it.effect("when it opens and cannot be written, with one line on standard error", () =>
      Effect.gen(function*() {
        const { at, mstack, state } = newComputer()
        const healthy = ways.map(([args]) => mstack(args))
        expect(healthy.map(({ code }) => code)).toEqual(ways.map(([, code]) => code))
        chmodSync(join(state, "state.db"), 0o400)
        expect(ways.map(([args]) => mstack(args))).toEqual(healthy.map((one) => ({ ...one, err: `${one.err}${notKept}` })))
        chmodSync(join(state, "state.db"), 0o600)
        expect((yield* kept(at)).calls).toHaveLength(ways.length)
      }))

    it.effect("when the one of the project is damaged: the rows go to the one of the computer", () =>
      Effect.gen(function*() {
        const { at, mstack, state } = newComputer()
        const healthy = ways.map(([args]) => mstack(args))
        damage(join(state, "state.db"))
        expect(ways.map(([args]) => mstack(args))).toEqual(healthy)
        expect((yield* keptByMachine(at)).calls.map((one) => one.exit_code).sort()).toEqual([0, 1, 2, 3, 4])
      }))

    const machineDb = (mstackHome: string) => join(mstackHome, "machine.db")
    const broken: ReadonlyArray<readonly [string, (mstackHome: string) => void]> = [
      ["cannot be made", (mstackHome) => chmodSync(mstackHome, 0o500)],
      ["cannot be written", (mstackHome) => {
        writeFileSync(machineDb(mstackHome), "")
        chmodSync(machineDb(mstackHome), 0o400)
        chmodSync(mstackHome, 0o500)
      }],
      ["is damaged", (mstackHome) => damage(machineDb(mstackHome))],
      ["cannot be looked for", (mstackHome) => chmodSync(mstackHome, 0o000)]
    ]
    for (const [how, spoil] of broken) {
      it.effect(`when the one of the computer ${how}, and the first call with an id is done once and kept`, () =>
        Effect.gen(function*() {
          const { at, mstack, mstackHome } = newComputer()
          mkdirSync(mstackHome)
          spoil(mstackHome)
          const add = () => mstack(["sample", "add", "--line", "a", "--request-id", id])
          const first = add()
          const again = add()
          chmodSync(mstackHome, 0o700)
          expect(first).toEqual({ code: 0, out: "{\"added\":\"a\"}\n", err: "" })
          expect(again).toEqual(first)
          expect((yield* kept(at)).calls).toMatchObject([{ program: "sample add", exit_code: 0, output: "[{\"added\":\"a\"}]" }])
        }))
    }

    it.effect("when there is no project and the one of the computer cannot be made, though the call has an id", () =>
      Effect.sync(() => {
        const { at, mstack, mstackHome } = newComputer()
        chmodSync(join(at, "home"), 0o500)
        const ended = mstack(["sample", "add", "--line", "a", "--request-id", id], at)
        chmodSync(join(at, "home"), 0o700)
        expect(ended).toEqual({
          code: 0, out: "{\"added\":\"a\"}\n", err: `mstack: the result was not kept. Do not repeat this call with the same id\n${notKept}`
        })
        // One that is there and does not open may have that call, so it is not done again
        mkdirSync(mstackHome)
        damage(machineDb(mstackHome))
        expect(mstack(["sample", "add", "--line", "a", "--request-id", id], at)).toMatchObject({ code: 3, out: "" })
      }))

    it.effect("when the two are damaged", () =>
      Effect.sync(() => {
        const { mstack, mstackHome, state } = newComputer()
        const healthy = ways.map(([args]) => mstack(args))
        damage(join(state, "state.db"))
        mkdirSync(mstackHome, { recursive: true })
        damage(join(mstackHome, "machine.db"))
        expect(ways.map(([args]) => mstack(args))).toEqual(healthy.map((one) => ({ ...one, err: `${one.err}${notKept}` })))
      }))
  })
})
