import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { join } from "node:path"
import { Files, Platform } from "../../core/services/platform.ts"
import { layer as filesLayer } from "../files.ts"
import { layer as processesLayer } from "../process.ts"
import { parseMemory, platformMacos } from "./platform.ts"

describe("what it reads", () => {
  it("counts the memory that programs can still take", () => {
    const text = `Mach Virtual Memory Statistics: (page size of 16384 bytes)
Pages free:                                       10.
Pages wired down:                                 20.
Pages purgeable:                                   5.
Anonymous pages:                                  35.
Pages occupied by compressor:                     30.
`
    expect(parseMemory(100 * 16384, text, "2\n")).toEqual({ total: 100 * 16384, free: 20 * 16384, pressure: "some" })
    expect(parseMemory(100 * 16384, text, "3\n")).toBeUndefined()
    expect(parseMemory(100 * 16384, "something else", "1\n")).toBeUndefined()
  })
})

describe.runIf(process.platform === "darwin")("this Mac", () => {
  const withHome = <E>(use: (home: string) => Effect.Effect<void, E, Platform>) =>
    Effect.gen(function*() {
      const files = yield* Files
      const folder = yield* files.temporaryFolder("mac-")
      const home = join(folder, "home")
      const realHome = join(folder, "real-home")
      yield* files.makeFolder(realHome, 0o700)
      yield* files.makeFolder(join(home, "Library", "CloudStorage"), 0o700)
      yield* files.makeFolder(join(home, "Library", "Mobile Documents"), 0o700)
      yield* use(home).pipe(Effect.provide(platformMacos({ home, realHome })))
    }).pipe(Effect.scoped, Effect.provide(Layer.merge(filesLayer, processesLayer)))

  const withZone = <A, E, R>(zone: string | undefined, work: Effect.Effect<A, E, R>) =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const before = process.env["TZ"]
        if (zone === undefined) delete process.env["TZ"]
        else process.env["TZ"] = zone
        return before
      }),
      () => work,
      (before) =>
        Effect.sync(() => {
          if (before === undefined) delete process.env["TZ"]
          else process.env["TZ"] = before
        })
    )

  it.live("says its home, its hour, its memory and its load", () =>
    withHome((home) => Effect.gen(function*() {
      const platform = yield* Platform
      expect(platform.mstackHome).toBe(join(home, ".mstack"))
      expect(yield* withZone("Asia/Tokyo", platform.timeZone)).toBe("Asia/Tokyo")
      const own = yield* withZone(undefined, platform.timeZone)
      expect(yield* withZone("nowhere", platform.timeZone)).toBe(own)
      expect(() => new Intl.DateTimeFormat("en", { timeZone: own })).not.toThrow()
      const memory = yield* platform.memory
      expect(memory.free).toBeGreaterThan(0)
      expect(memory.free).toBeLessThan(memory.total)
      const load = yield* platform.load
      expect(load.cores).toBeGreaterThan(0)
      expect(load.lastMinute).toBeGreaterThanOrEqual(0)
    })))

  it.live("knows whether it is plugged in, and that its own disk is not of the network", () =>
    withHome((home) => Effect.gen(function*() {
      const platform = yield* Platform
      expect(typeof (yield* platform.pluggedIn)).toBe("boolean")
      expect(yield* platform.isLocalDisk(home)).toBe(true)
      expect(yield* platform.isLocalDisk("/")).toBe(true)
      expect(yield* platform.isLocalDisk(join(home, "not there", "yet"))).toBe(true)
      expect(yield* platform.isLocalDisk(join(home, "Library", "CloudStorage", "x"))).toBe(false)
    })))
})
