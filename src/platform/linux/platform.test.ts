import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { Platform } from "../../core/services/platform.ts"
import type { Processes } from "../../core/services/platform.ts"
import { layerLinux, Linux } from "./fixtures/linux.ts"

const onLinux = <A, E>(name: string, work: Effect.Effect<A, E, Platform | Linux | Processes>, screen: Readonly<Record<string, string>> = {}) =>
  it.effect(name, () => Effect.suspend(() => Effect.provide(work, layerLinux("/home/ana", { screen }))))

const supply = (name: string, its: Readonly<Record<string, string>>) =>
  Object.entries(its).map(([one, text]) => [`/sys/class/power_supply/${name}/${one}`, `${text}\n`] as const)
const put = (files: Map<string, string>, rows: ReadonlyArray<readonly [string, string]>) => rows.forEach(([path, text]) => files.set(path, text))

describe("the charger", () => {
  onLinux("is always there on a computer with no battery, and the one of a mouse is not one", Effect.gen(function*() {
    const { files } = yield* Linux
    const { pluggedIn } = yield* Platform
    expect(yield* pluggedIn).toBe(true)
    put(files, supply("hidpp_battery_0", { type: "Battery", scope: "Device", status: "Discharging" }))
    expect(yield* pluggedIn).toBe(true)
  }))

  onLinux("is told from the battery, on a laptop", Effect.gen(function*() {
    const { files } = yield* Linux
    const { pluggedIn } = yield* Platform
    put(files, supply("BAT0", { type: "Battery", status: "Charging" }))
    expect(yield* pluggedIn).toBe(true)
    put(files, supply("BAT0", { status: "Discharging" }))
    expect(yield* pluggedIn).toBe(false)
    // Plugged in, and full: the battery alone would not say it
    put(files, [...supply("AC", { type: "Mains", online: "1" }), ...supply("BAT0", { status: "Not charging" })])
    expect(yield* pluggedIn).toBe(true)
    put(files, supply("AC", { online: "0" }))
    expect(yield* pluggedIn).toBe(false)
    put(files, supply("ucsi-source-psy-USBC000:001", { type: "USB", online: "1" }))
    expect(yield* pluggedIn).toBe(true)
  }))

  onLinux("is not there while a battery of emergency feeds the computer", Effect.gen(function*() {
    const { files } = yield* Linux
    put(files, supply("ups", { type: "UPS", status: "Full" }))
    expect(yield* (yield* Platform).pluggedIn).toBe(true)
    put(files, supply("ups", { status: "Discharging" }))
    expect(yield* (yield* Platform).pluggedIn).toBe(false)
  }))
})

describe("not sleeping", () => {
  onLinux("asks for nothing on a server", Effect.gen(function*() {
    yield* Effect.scoped((yield* Platform).keepAwake("work"))
    expect((yield* Linux).asked).toEqual([])
  }))

  onLinux("holds one `systemd-inhibit` on a laptop while the scope is open, and another one if somebody ends it", Effect.gen(function*() {
    const linux = yield* Linux
    const platform = yield* Platform
    linux.files.set("/sys/class/dmi/id/chassis_type", "10\n")
    yield* Effect.scoped(Effect.gen(function*() {
      yield* platform.keepAwake("the team has work")
      expect(linux.asked).toEqual([`systemd-inhibit --what=idle --mode=block --who=mstack --why=the team has work tail --pid=${process.pid} -f /dev/null`])
      const [end] = [...linux.awake.values()]
      yield* end!
      while (linux.awake.size === 0) yield* TestClock.adjust("1 second")
      expect(linux.asked).toHaveLength(2)
    }))
    expect(linux.awake.size).toBe(0)
    yield* TestClock.adjust("1 hour")
    expect(linux.asked).toHaveLength(2)
  }))

  onLinux("does not insist each second when the system refuses it", Effect.gen(function*() {
    const linux = yield* Linux
    put(linux.files, supply("BAT0", { type: "Battery", status: "Charging" }))
    linux.refuses.set("systemd-inhibit", { says: "Access denied", left: 1000 })
    yield* Effect.scoped(Effect.gen(function*() {
      yield* (yield* Platform).keepAwake("work")
      yield* TestClock.adjust("10 minutes")
    }))
    expect(linux.asked.length).toBeGreaterThan(5)
    expect(linux.asked.length).toBeLessThan(14)
  }))
})

describe("opening", () => {
  onLinux("on a server says what to open in another computer", Effect.gen(function*() {
    const error = yield* Effect.flip((yield* Platform).open("https://example.com/a?b=1"))
    expect(error.message).toContain("https://example.com/a?b=1")
    expect((yield* Linux).asked).toEqual([])
  }))

  onLinux("does not wait for a browser to be closed, says when it did not open, and takes nothing else", Effect.gen(function*() {
    const linux = yield* Linux
    const platform = yield* Platform
    const opening = yield* Effect.forkChild(platform.open("/a b/c.html"))
    yield* TestClock.adjust("5 seconds")
    yield* Fiber.join(opening)
    expect(linux.asked).toEqual(["xdg-open /a b/c.html"])
    linux.refuses.set("xdg-open", { says: "", code: 3, left: 1 })
    expect((yield* Effect.flip(platform.open("https://example.com"))).message).toContain("ended with 3")
    for (const target of ["-a", "firefox", "ssh://x"]) expect(yield* Effect.flip(platform.open(target))).toMatchObject({ _tag: "Unavailable" })
    expect(linux.asked).toHaveLength(2)
  }), { WAYLAND_DISPLAY: "wayland-0" })
})
