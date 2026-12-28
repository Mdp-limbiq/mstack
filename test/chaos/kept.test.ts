import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { spawn } from "node:child_process"
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { Files, Processes } from "../../src/core/services/platform.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import type { World } from "../support/world.ts"
import { inKeptWorld, placeOf } from "./kept.ts"

const print = () => Effect.void
const place = Effect.flatMap(Files, (files) => Effect.map(files.temporaryFolder("mstack kept "), (folder) => join(folder, "left")))
const logOf = (folder: string) => readFileSync(join(folder, "run.log"), "utf8")

const live = (name: string, test: Effect.Effect<unknown, unknown, any>, most = 60_000) =>
  it.live(name, () => Effect.asVoid(test.pipe(Effect.scoped, Effect.provide(layerSystem))) as Effect.Effect<void, unknown>, most)

describe("a run with a stand-in for the team", () => {
  /** What `run` does in its computer, and where the computer is after it. */
  const after = Effect.fnUntraced(function*(keep: string, run: (world: World) => Effect.Effect<{ readonly isGood: boolean; readonly lines: ReadonlyArray<string> }, unknown, any>) {
    let folder: string | undefined
    let root = ""
    const exit = yield* Effect.exit(inKeptWorld({ seed: 7, print, keep, kept: (its) => void (folder = its) }, (world, tell) => {
      root = world.root
      return Effect.andThen(tell("it started"), run(world))
    }))
    expect(existsSync(root)).toBe(false)
    return { exit, folder }
  })
  const result = (isGood: boolean) => Effect.succeed({ isGood, lines: [isGood ? "yes  all" : "NO   the records are right"] })

  live("leaves nothing when it is good", Effect.gen(function*() {
    const keep = yield* place
    expect((yield* after(keep, () => result(true))).folder).toBeUndefined()
    expect(existsSync(keep)).toBe(false)
  }))

  live("leaves its computer when a check does not hold, with what was written, and what it had running is ended before", Effect.gen(function*() {
    const keep = yield* place
    let pid = 0
    const { folder } = yield* after(keep, (world) =>
      Effect.gen(function*() {
        const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { env: world.env, detached: true, stdio: "ignore" })
        pid = child.pid!
        writeFileSync(join(world.root, "model.log"), "what it said\n")
        return yield* result(false)
      }))
    expect(folder).toBe(keep)
    expect(readFileSync(join(keep, "model.log"), "utf8")).toBe("what it said\n")
    expect(existsSync(join(keep, "project", ".git"))).toBe(true)
    expect(logOf(keep)).toMatch(/it started\n.*NO {3}the records are right\n.*it is not good\n$/s)
    expect(yield* (yield* Processes).withMarker("MSTACK_TEST_WORLD").pipe(Effect.map((all) => all.some((one) => one.pid === pid)))).toBe(false)
  }))

  live("leaves its computer when it breaks, with why", Effect.gen(function*() {
    const keep = yield* place
    const { exit, folder } = yield* after(keep, () => Effect.die(new Error("the owner could not go on")))
    expect(exit._tag).toBe("Failure")
    expect(folder).toBe(keep)
    expect(logOf(keep)).toContain("the owner could not go on")
  }))

  live("takes a new name when there is one, and changes nothing of it", Effect.gen(function*() {
    const keep = yield* place
    yield* after(keep, () => result(false))
    const before = [readdirSync(keep), logOf(keep)]
    expect((yield* after(keep, () => result(false))).folder).toBe(`${keep}-2`)
    expect((yield* after(keep, () => Effect.interrupt)).folder).toBe(`${keep}-3`)
    expect([readdirSync(keep), logOf(keep)]).toEqual(before)
  }))

  it("without `--keep` the place is in build/kept, with the hour and the seed", () => {
    expect(placeOf(7, new Date("2026-12-24T15:04:05.678Z"))).toBe(join(import.meta.dirname, "../../build/kept/2026-12-24T15-04-05-seed-7"))
  })
})

describe("the real run", () => {
  /** `node test/chaos/run.ts` until it ends. With a signal, that it gets when its team starts. */
  const runs = (keep: string, minutes: string, signal?: NodeJS.Signals) =>
    Effect.callback<{ readonly code: number | null; readonly lines: ReadonlyArray<string> }>((resume) => {
      const child = spawn(process.execPath, [join(import.meta.dirname, "run.ts"), "--changes", "1", "--seed", "7", "--minutes", minutes, "--keep", keep], { stdio: ["ignore", "pipe", "pipe"] })
      let out = ""
      let isSent = false
      const heard = (chunk: Buffer) => {
        out += chunk.toString()
        if (signal === undefined || isSent || !out.includes("1 changes in 1 requests")) return
        isSent = true
        child.kill(signal)
      }
      child.stdout.on("data", heard)
      child.stderr.on("data", heard)
      child.on("close", (code) => resume(Effect.succeed({ code, lines: out.trimEnd().split("\n") })))
      return Effect.sync(() => void child.kill("SIGTERM"))
    })
  const isWhole = (folder: string) => {
    expect(readdirSync(folder)).toEqual(expect.arrayContaining(["home", "run.log", "work"]))
    expect(existsSync(join(folder, "work", "facturas", ".mstack", "state", "state.db"))).toBe(true)
  }

  live("that is given up twice with the same seed leaves two folders", Effect.gen(function*() {
    const keep = yield* place
    for (const folder of [keep, `${keep}-2`]) {
      const { code, lines } = yield* runs(keep, "0.02")
      expect([code, ...lines.slice(-2)]).toEqual([1, `all of it is in ${folder}`, "NOT GOOD"])
      isWhole(folder)
      expect(logOf(folder)).toContain("NO   all of it ended")
    }
  }), 360_000)

  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"] as const) {
    live(`that gets a ${signal} leaves its folder`, Effect.gen(function*() {
      const keep = yield* place
      const { code, lines } = yield* runs(keep, "15", signal)
      expect([code, ...lines.slice(-2)]).toEqual([3, `all of it is in ${keep}`, "NOT GOOD"])
      isWhole(keep)
    }), 360_000)
  }
})
