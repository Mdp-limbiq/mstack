import { describe, expect, it } from "@effect/vitest"
import { Effect, Schedule } from "effect"
import { homedir, totalmem } from "node:os"
import { randomUUID } from "node:crypto"
import { join } from "node:path"
import { Platform, Processes } from "../../src/core/services/platform.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { asDsh } from "../../src/platform/linux/bubblewrap.ts"
import { layerPlatformLinux } from "../../src/platform/linux/platform.ts"

const onLinux = describe.runIf(process.platform === "linux")

onLinux("this Linux", () => {
  it.live("says its home, its hour, its memory, its load and its disk", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      expect(platform.system).toBe("linux")
      expect(platform.mstackHome).toBe(join(homedir(), ".mstack"))
      const zone = yield* platform.timeZone
      expect(() => new Intl.DateTimeFormat("en", { timeZone: zone })).not.toThrow()
      const memory = yield* platform.memory
      expect(memory.total).toBeLessThanOrEqual(totalmem())
      expect(memory.free).toBeGreaterThan(0)
      expect(memory.free).toBeLessThan(memory.total)
      const load = yield* platform.load
      expect(load.cores).toBeGreaterThan(0)
      expect(load.lastMinute).toBeGreaterThanOrEqual(0)
      expect(typeof (yield* platform.pluggedIn)).toBe("boolean")
      expect(yield* platform.isLocalDisk(import.meta.dirname)).toBe(true)
      expect(yield* platform.isLocalDisk(join(homedir(), "not there", "yet"))).toBe(true)
    }).pipe(Effect.provide(layerPlatformLinux)))
})

onLinux("a program inside bubblewrap", () => {
  it.live("is seen from outside, with its memory and its mark, and ends with its group", () =>
    Effect.gen(function*() {
      const processes = yield* Processes
      const mark = randomUUID()
      const script = "globalThis.kept = Buffer.alloc(150e6, 1); setInterval(() => {}, 1e9)"
      const child = yield* processes.start("bwrap", [...asDsh, "--", process.execPath, "-e", script], { env: { MSTACK_SESSION: mark } })
      const often = Schedule.spaced("50 millis")
      yield* Effect.repeat(processes.treeMemory(child.pid), { until: (bytes) => bytes > 150e6, schedule: often })
      const marked = yield* processes.withMarker("MSTACK_SESSION", mark)
      expect(marked.some(({ command }) => command.includes("Buffer.alloc") && !command.startsWith("bwrap"))).toBe(true)
      yield* child.end
      // The kernel ends what is inside when its first process ends
      yield* Effect.repeat(processes.withMarker("MSTACK_SESSION", mark), { until: (all) => all.length === 0, schedule: often })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)))
})
