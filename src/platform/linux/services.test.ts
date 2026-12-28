import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { TestClock } from "effect/testing"
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { afterEach, beforeEach } from "vitest"
import { Platform } from "../../core/services/platform.ts"
import type { ServiceUnit } from "../../core/services/platform.ts"
import { layerLinux, Linux } from "./fixtures/linux.ts"
import { plainPath, quoted, unitOf } from "./unit-file.ts"

// With a `systemctl` that writes down what it is asked. What the real one does is in test/linux/systemd.test.ts.

let home = ""
beforeEach(() => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "mstack a home ")))
})
afterEach(() => rmSync(home, { recursive: true, force: true }))
const onLinux = Layer.suspend(() => layerLinux(home))

/** Moves the clock until it ends. The files that it writes are of the disk, and look at no clock. */
const untilItEnds = Effect.fnUntraced(function*<A, E>(fiber: Fiber.Fiber<A, E>) {
  while (fiber.pollUnsafe() === undefined) {
    yield* TestClock.adjust("1 second")
    yield* Effect.promise(() => new Promise<void>((done) => setImmediate(done)))
  }
  return yield* Fiber.join(fiber)
})

const unit = (name = "facturas"): ServiceUnit => ({
  name,
  program: "/opt/node/bin/node",
  args: ["/opt/mstack/dist/mstack.mjs", "supervise", "--project", "/home/ana/Mis \"cosas\" 100% $HOME ; <más>"],
  cwd: home,
  env: { PATH: "/opt/node/bin:/usr/bin", A: "50% \\ \"b\"" },
  logPath: join(home, ".mstack", "logs", `${name}.log`)
})
const label = "mstack@facturas.service"
const units = () => join(home, ".config", "systemd", "user")
const note = () => join(home, ".mstack", "linger")

describe("the file of systemd", () => {
  it("says when it starts again, who is told to end, and its limit", () => {
    expect(unitOf({ ...unit(), cwd: "/home/ana", logPath: "/home/ana/.mstack/logs/facturas.log" })).toBe(`[Unit]
Description=mstack, facturas
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=":/opt/node/bin/node" "/opt/mstack/dist/mstack.mjs" "supervise" "--project" "/home/ana/Mis \\"cosas\\" 100%% $HOME ; <más>"
WorkingDirectory=/home/ana
Environment="A=50%% \\\\ \\"b\\""
Environment="PATH=/opt/node/bin:/usr/bin"
Restart=on-failure
RestartForceExitStatus=SIGHUP SIGINT SIGTERM SIGPIPE
RestartSec=10
KillMode=mixed
TimeoutStopSec=60
MemoryMax=75%
OOMPolicy=continue
StandardOutput=append:/home/ana/.mstack/logs/facturas.log
StandardError=append:/home/ana/.mstack/logs/facturas.log

[Install]
WantedBy=default.target
`)
  })

  it("has one line for each thing, whatever a path has", () => {
    expect(quoted("a\nExecStop=/bin/x\t\\")).toBe("\"a\\x0aExecStop=/bin/x\\x09\\\\\"")
    expect(plainPath("/a b/50%")).toBe("/a b/50%%")
    expect(["/a\nb", "/a\\", "/a ", "/a\u007f"].map(plainPath)).toEqual([undefined, undefined, undefined, undefined])
  })

  it.effect("is refused when a line cannot say its folder", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const odd = { ...unit(), logPath: `${home}/a\nExecStart=/bin/x.log` }
      expect((yield* Effect.flip(platform.serviceFile(odd))).message).toContain("cannot read the path")
      expect(yield* Effect.flip(platform.installService(odd))).toMatchObject({ _tag: "Unavailable" })
      expect((yield* Linux).asked).toEqual([])
    }).pipe(Effect.provide(onLinux)))
})

describe("a service", () => {
  it.effect("is written, started, stopped, started again and removed, and leaves nothing", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const linux = yield* Linux
      const { content, path } = yield* platform.serviceFile(unit())
      expect(path).toBe(join(units(), label))
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: false, running: false })
      expect((yield* Effect.flip(platform.startService("facturas"))).message).toContain("setup --install")
      expect(existsSync(path)).toBe(false)

      yield* platform.installService(unit())
      expect(readFileSync(path, "utf8")).toBe(content)
      expect(statSync(path).mode & 0o777).toBe(0o644)
      expect(existsSync(join(home, ".mstack", "logs"))).toBe(true)
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: true, running: true, pid: 4000 })

      yield* platform.stopService("facturas")
      yield* platform.stopService("facturas")
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: true, running: false })
      yield* platform.startService("facturas")
      expect((yield* platform.serviceState("facturas")).running).toBe(true)
      yield* platform.removeService("facturas")
      yield* platform.removeService("facturas")
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: false, running: false })
      expect(readdirSync(units())).toEqual([])
      expect(linux.files.has("/var/lib/systemd/linger/ana")).toBe(false)

      const user = "systemctl --user --no-pager"
      const remove = [`${user} daemon-reload`, `${user} reset-failed ${label}`]
      expect(linux.asked).toEqual([
        "loginctl --no-ask-password enable-linger ana",
        `${user} daemon-reload`, `${user} enable ${label}`, `${user} start ${label}`,
        `${user} stop ${label}`,
        `${user} start ${label}`,
        `${user} stop ${label}`, ...remove, "loginctl --no-ask-password disable-linger ana",
        ...remove
      ])
    }).pipe(Effect.provide(onLinux)))

  it.effect("runs with its new file when it is installed again", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { runs } = yield* Linux
      yield* platform.installService(unit())
      const next = { ...unit(), program: "/opt/node-27/bin/node" }
      yield* platform.installService(next)
      expect(runs.get(label)).toBe((yield* platform.serviceFile(next)).content)
    }).pipe(Effect.provide(onLinux)))

  it.effect("is not installed when it would not come back with the computer", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { files } = yield* Linux
      yield* platform.installService(unit())
      rmSync(join(units(), "default.target.wants", label))
      expect(yield* platform.serviceState("facturas")).toMatchObject({ installed: false, running: true })
      yield* platform.installService(unit())
      files.delete("/var/lib/systemd/linger/ana")
      expect(yield* platform.serviceState("facturas")).toMatchObject({ installed: false, running: true })
    }).pipe(Effect.provide(onLinux)))

  it.effect("takes away the linger with the last one, and only if it brought it", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { asked, files } = yield* Linux
      yield* platform.installService(unit())
      yield* platform.installService(unit("notifier"))
      expect(existsSync(note())).toBe(true)
      yield* platform.removeService("facturas")
      expect(files.has("/var/lib/systemd/linger/ana")).toBe(true)
      yield* platform.removeService("notifier")
      expect(files.has("/var/lib/systemd/linger/ana")).toBe(false)
      expect(existsSync(note())).toBe(false)

      files.set("/var/lib/systemd/linger/ana", "")
      asked.length = 0
      yield* platform.installService(unit())
      yield* platform.removeService("facturas")
      expect(files.has("/var/lib/systemd/linger/ana")).toBe(true)
      expect(asked.filter((one) => one.startsWith("loginctl"))).toEqual([])
    }).pipe(Effect.provide(onLinux)))

  it.effect("writes nothing without the linger, and says the command of the owner", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { refuses } = yield* Linux
      refuses.set("loginctl", { says: "Could not enable linger: Interactive authentication required.", left: 1 })
      const { message } = yield* Effect.flip(platform.installService(unit()))
      expect(message).toContain("sudo loginctl enable-linger ana")
      expect(message).toContain("Interactive authentication required")
      expect(existsSync(units())).toBe(false)
      expect(existsSync(note())).toBe(false)
    }).pipe(Effect.provide(onLinux)))

  it.effect("says the command of the owner when the linger cannot be turned off, and ends once they did it", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { files, refuses } = yield* Linux
      yield* platform.installService(unit())
      refuses.set("loginctl", { says: "Could not disable linger: Interactive authentication required.", left: 9 })
      const { message } = yield* Effect.flip(platform.removeService("facturas"))
      expect(message).toContain("sudo loginctl disable-linger ana")
      expect(message).toContain("Interactive authentication required")
      expect(existsSync(note())).toBe(true)
      files.delete("/var/lib/systemd/linger/ana")
      yield* platform.removeService("facturas")
      expect(existsSync(note())).toBe(false)
    }).pipe(Effect.provide(onLinux)))

  it.effect("is stopped also while it waits to start again", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { asked, units, waiting } = yield* Linux
      yield* platform.installService(unit())
      units.get(label)!.pid = undefined
      waiting.add(label)
      expect(yield* platform.serviceState("facturas")).toEqual({ installed: true, running: false })
      asked.length = 0
      yield* platform.stopService("facturas")
      expect(asked).toEqual([`systemctl --user --no-pager stop ${label}`])
    }).pipe(Effect.provide(onLinux)))

  it.effect("does not say that it turned on the linger when it could not even ask for it", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const linux = yield* Linux
      linux.has = ["bwrap", "systemctl"]
      expect(yield* Effect.flip(platform.installService(unit()))).toMatchObject({ _tag: "Unavailable", needs: "loginctl" })
      expect(existsSync(note())).toBe(false)
    }).pipe(Effect.provide(onLinux)))

  it.effect("waits for the systemd of a user that had none, and says why it does not start", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const { refuses } = yield* Linux
      refuses.set("show-environment", { says: "Failed to connect to user scope bus via local transport: No such file or directory", left: 3 })
      yield* untilItEnds(yield* Effect.forkChild(platform.installService(unit())))
      expect((yield* platform.serviceState("facturas")).running).toBe(true)
      refuses.set("start", { says: "Job for mstack@facturas.service failed because the control process exited with error code.", left: 1 })
      expect((yield* Effect.flip(platform.installService(unit()))).message).toContain("Job for")
      refuses.set("show", { says: "System has not been booted with systemd as init system (PID 1). Can't operate.", left: 1 })
      expect((yield* Effect.flip(platform.serviceState("facturas"))).message).toContain("has not been booted with systemd")
    }).pipe(Effect.provide(onLinux)))

  it.effect("is refused by a systemd that does not know what its file says", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const linux = yield* Linux
      linux.version = 239
      expect((yield* Effect.flip(platform.installService(unit()))).message).toMatch(/systemd 244.*239/)
      expect(linux.asked).toEqual([])
      expect(existsSync(units())).toBe(false)
    }).pipe(Effect.provide(onLinux)))

  it.effect("is never one of the systemd of this user when HOME is another folder", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const linux = yield* Linux
      for (const work of [platform.serviceState("facturas"), platform.installService(unit()), platform.removeService("facturas")]) {
        expect((yield* Effect.flip(work as Effect.Effect<unknown, Error>)).message).toContain("HOME is")
      }
      expect(linux.asked).toEqual([])
      expect(existsSync(units())).toBe(false)
    }).pipe(Effect.provide(Layer.suspend(() => layerLinux(home, { realHome: "/home/ana" })))))
})
