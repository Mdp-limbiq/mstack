import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { execFileSync } from "node:child_process"
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach } from "vitest"
import { Platform } from "../../core/services/platform.ts"
import type { ServiceUnit } from "../../core/services/platform.ts"
import { isLocalIn, mountedOn } from "./disk.ts"
import { layerMac, Mac } from "./fixtures/mac.ts"
import { plistOf } from "./launchd.ts"
import { parsePower } from "./power.ts"

// With a `launchctl` that writes down what it is asked. What the real one does is a trial by hand.

let home = ""
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mstack a home ")))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))

/** Moves the clock until it ends. The files that it writes are of the disk, and look at no clock. */
const untilItEnds = Effect.fnUntraced(function*<A, E>(fiber: Fiber.Fiber<A, E>) {
  while (fiber.pollUnsafe() === undefined) {
    yield* TestClock.adjust("1 second")
    yield* Effect.promise(() => new Promise<void>((done) => setImmediate(done)))
  }
  return yield* Fiber.join(fiber)
})

const uid = process.getuid!()
const unit = (): ServiceUnit => ({
  name: "facturas",
  program: "/opt/node/bin/node",
  args: ["/opt/mstack/dist/mstack.mjs", "supervise", "--project", "/Users/ana/Mis \"cosas\" & <más>"],
  cwd: home,
  env: { PATH: "/opt/node/bin:/usr/bin", A: "1" },
  logPath: join(home, ".mstack", "logs", "facturas.log")
})
const target = `gui/${uid}/com.mstack.facturas`

describe.runIf(process.platform === "darwin")("the file of launchd", () => {
  it("is one that the system reads, whatever its texts have, and says when it starts again", () => {
    const text = plistOf(unit())
    // `-` is standard input
    expect(execFileSync("/usr/bin/plutil", ["-lint", "-"], { input: text, encoding: "utf8" })).toContain("OK")
    const read = JSON.parse(execFileSync("/usr/bin/plutil", ["-convert", "json", "-o", "-", "-"], { input: text, encoding: "utf8" })) as unknown
    expect(read).toEqual({
      Label: "com.mstack.facturas",
      ProgramArguments: [unit().program, ...unit().args],
      WorkingDirectory: home,
      EnvironmentVariables: unit().env,
      RunAtLoad: true,
      KeepAlive: { SuccessfulExit: false },
      ExitTimeOut: 60,
      ProcessType: "Interactive",
      StandardOutPath: unit().logPath,
      StandardErrorPath: unit().logPath
    })
  })
})

describe("a service", () => {
  it.effect("is written, started, stopped, started again and removed", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const mac = yield* Mac
      const { content, path } = yield* platform.serviceFile(unit())
      expect(path).toBe(join(home, "Library", "LaunchAgents", "com.mstack.facturas.plist"))
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: false, running: false })
      expect((yield* Effect.flip(platform.startService("facturas"))).message).toContain("setup --install")
      expect(existsSync(path)).toBe(false)

      yield* platform.installService(unit())
      expect(readFileSync(path, "utf8")).toBe(content)
      // launchd reads none that others can write
      expect(statSync(path).mode & 0o777).toBe(0o644)
      expect(existsSync(join(home, ".mstack", "logs"))).toBe(true)
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: true, running: true, pid: 4000 })

      yield* platform.installService(unit())
      yield* platform.stopService("facturas")
      yield* platform.stopService("facturas")
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: true, running: false })
      yield* platform.startService("facturas")
      mac.loaded.get("com.mstack.facturas")!.pid = undefined
      yield* platform.startService("facturas")
      expect((yield* platform.serviceState("facturas")).pid).toBe(5000)
      yield* platform.removeService("facturas")
      yield* platform.removeService("facturas")
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: false, running: false })

      const load = [`enable ${target}`, `bootstrap gui/${uid} ${path}`]
      expect(mac.asked).toEqual([
        ...load,
        `bootout ${target}`, ...load,
        `bootout ${target}`,
        ...load,
        `kickstart ${target}`,
        `bootout ${target}`
      ].map((one) => `/bin/launchctl ${one}`))
    }).pipe(Effect.provide(Layer.suspend(() => layerMac(home)))))

  it.effect("is tried again while launchd still ends the one before, and says why it does not start", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const mac = yield* Mac
      mac.refuses = { says: "Bootstrap failed: 5: Input/output error", left: 2 }
      const first = yield* Effect.forkChild(platform.installService(unit()))
      yield* untilItEnds(first)
      expect((yield* platform.serviceState("facturas")).running).toBe(true)
      mac.refuses = { says: "Bootstrap failed: 125: Domain does not support specified action", left: 100 }
      const second = yield* Effect.forkChild(Effect.flip(platform.installService(unit())))
      expect((yield* untilItEnds(second)).message).toContain("Domain does not support")
    }).pipe(Effect.provide(Layer.suspend(() => layerMac(home)))))

  it.effect("is never one of the launchd of this user when HOME is another folder", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const mac = yield* Mac
      for (const work of [platform.serviceState("facturas"), platform.installService(unit()), platform.removeService("facturas")]) {
        expect((yield* Effect.flip(work as Effect.Effect<unknown, Error>)).message).toContain("HOME is")
      }
      expect(mac.asked).toEqual([])
      expect(existsSync(join(home, "Library", "LaunchAgents", "com.mstack.facturas.plist"))).toBe(false)
    }).pipe(Effect.provide(Layer.suspend(() => layerMac(home, "/Users/ana")))))
})

describe("not sleeping", () => {
  it.effect("holds one `caffeinate` while the scope is open, and another one if somebody ends it", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const mac = yield* Mac
      yield* Effect.scoped(Effect.gen(function*() {
        yield* platform.keepAwake("work")
        expect(mac.asked).toEqual([`/usr/bin/caffeinate -s -w ${process.pid}`])
        const [end] = [...mac.awake.values()]
        yield* end!
        while (mac.awake.size === 0) yield* TestClock.adjust("1 second")
        expect(mac.asked).toHaveLength(2)
      }))
      expect(mac.awake.size).toBe(0)
      yield* TestClock.adjust("1 hour")
      expect(mac.asked).toHaveLength(2)
    }).pipe(Effect.provide(Layer.suspend(() => layerMac(home)))))

  it.effect("knows the charger from the battery and from one of emergency", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const mac = yield* Mac
      expect(yield* platform.pluggedIn).toBe(true)
      mac.power = "Now drawing from 'Battery Power'\n -InternalBattery-0 (id=1)\t80%; discharging\n"
      expect(yield* platform.pluggedIn).toBe(false)
      expect(parsePower("Now drawing from 'UPS Power'\n")).toBe(false)
      mac.power = "nothing"
      expect(yield* Effect.flip(platform.pluggedIn)).toMatchObject({ _tag: "Unavailable" })
    }).pipe(Effect.provide(Layer.suspend(() => layerMac(home)))))
})

describe("a disk", () => {
  it.effect("of another computer is told apart, and so is a folder that a program keeps the same in several", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const mac = yield* Mac
      expect(yield* platform.isLocalDisk(home)).toBe(true)
      expect(yield* platform.isLocalDisk(join(home, "Library/Mobile Documents/com~apple~CloudDocs/x"))).toBe(true)
      mac.df = "Filesystem 512-blocks Used Available Capacity Mounted on\n//ana@nas/share 10 5 5 50% /Volumes/my share\n"
      mac.mounts += "//ana@nas/share on /Volumes/my share (smbfs, nodev, nosuid, mounted by ana)\n"
      expect(yield* platform.isLocalDisk(home)).toBe(false)
      mac.df = "?"
      expect(yield* Effect.flip(platform.isLocalDisk(home))).toMatchObject({ _tag: "Unavailable" })
    }).pipe(Effect.provide(Layer.suspend(() => layerMac(home)))))

  it("is read from the end of the line, whatever its name is", () => {
    expect(mountedOn("x\n/dev/disk1 1 1 1 100% /Volumes/a 5% b\n")).toBe("/Volumes/a 5% b")
    expect(isLocalIn("/dev/disk1 on /Volumes/a (b) (hfs, local)\n", "/Volumes/a (b)")).toBe(true)
    expect(isLocalIn("//x/local on /Volumes/local (smbfs, nodev)\n", "/Volumes/local")).toBe(false)
    expect(isLocalIn("", "/")).toBeUndefined()
  })
})

it.effect("opens a page or a file, and takes nothing else to `open`", () =>
  Effect.gen(function*() {
    const platform = yield* Platform
    const mac = yield* Mac
    yield* platform.open("https://example.com/a?b=1")
    yield* platform.open("/a b/c.html")
    expect(mac.asked).toEqual(["/usr/bin/open https://example.com/a?b=1", "/usr/bin/open /a b/c.html"])
    for (const target of ["-a", "Calculator.app", "ssh://x"]) expect(yield* Effect.flip(platform.open(target))).toMatchObject({ _tag: "Unavailable" })
    expect(mac.asked).toHaveLength(2)
  }).pipe(Effect.provide(Layer.suspend(() => layerMac(home)))))
