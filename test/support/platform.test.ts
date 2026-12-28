import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { Platform } from "../../src/core/services/platform.ts"
import { Computer, layerPlatform } from "./platform.ts"

describe("the computer in memory", () => {
  it.effect("is as the test says, also after it changes", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const computer = yield* Computer
      expect(platform.mstackHome).toBe("/home/ana/.mstack")
      expect(yield* platform.timeZone).toBe("Asia/Tokyo")
      expect((yield* platform.memory).pressure).toBe("none")
      yield* computer.set({ memory: { total: 8, free: 1, pressure: "high" }, load: { cores: 2, lastMinute: 9 }, pluggedIn: false })
      expect(yield* platform.memory).toEqual({ total: 8, free: 1, pressure: "high" })
      expect(yield* platform.load).toEqual({ cores: 2, lastMinute: 9 })
      expect(yield* platform.pluggedIn).toBe(false)
      yield* computer.set({ networkFolders: ["/net/share"] })
      expect(yield* platform.isLocalDisk("/net/share/project")).toBe(false)
      expect(yield* platform.isLocalDisk("/net/shared")).toBe(true)
      yield* Effect.scoped(Effect.gen(function*() {
        yield* platform.keepAwake("a check")
        expect(computer.awake()).toEqual(["a check"])
      }))
      expect(computer.awake()).toEqual([])
      yield* platform.open("https://example.com")
      expect(computer.opened).toEqual(["https://example.com"])
    }).pipe(Effect.provide(layerPlatform({ home: "/home/ana", timeZone: "Asia/Tokyo" }))))

  it.effect("installs, stops and removes a service", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const unit = { name: "notifier", program: "/bin/x", args: [], cwd: "/", env: {}, logPath: "/x.log" }
      expect((yield* Effect.flip(platform.startService("notifier")))._tag).toBe("Unavailable")
      yield* platform.installService(unit)
      expect(yield* platform.serviceState("notifier")).toEqual({ installed: true, running: true })
      yield* platform.stopService("notifier")
      expect(yield* platform.serviceState("notifier")).toEqual({ installed: true, running: false })
      yield* platform.removeService("notifier")
      expect(yield* platform.serviceState("notifier")).toEqual({ installed: false, running: false })
    }).pipe(Effect.provide(layerPlatform({ home: "/home/ana" }))))
})
