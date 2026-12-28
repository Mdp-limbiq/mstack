import { describe, expect, it } from "@effect/vitest"
import { Effect, Schedule } from "effect"
import { execFileSync, spawnSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import { join } from "node:path"
import { Files, Platform, Processes } from "../../src/core/services/platform.ts"
import type { ServiceUnit } from "../../src/core/services/platform.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { layerPlatformLinux } from "../../src/platform/linux/platform.ts"
import { outsideTemporary } from "../support/world.ts"

// The real systemd of the user, that is one and has no other home. So it runs only where somebody asks for it, in a computer
// made for this: test/linux/run.sh.

const name = "trial-of-mstack"
const label = `mstack@${name}.service`
const isAsked = process.platform === "linux" && process.env["MSTACK_TRY_SYSTEMD"] === "1"

interface Said {
  readonly what: string
  readonly pid: number
  readonly child?: number
  readonly args?: ReadonlyArray<string>
  readonly env?: string
  readonly cwd?: string
}

describe.runIf(isAsked)("the systemd of this user", () => {
  it.live("starts a service, brings it back when it fails and not when it ended well, and takes it out", () =>
    Effect.gen(function*() {
      const platform = yield* Platform
      const files = yield* Files
      const processes = yield* Processes
      yield* files.makeFolder(outsideTemporary)
      const folder = join(yield* files.real(outsideTemporary), "a service 100% $HOME")
      yield* files.remove(folder)
      yield* files.makeFolder(folder, 0o700)
      yield* Effect.addFinalizer(() => Effect.ignore(Effect.andThen(platform.removeService(name), files.remove(folder))))

      const odd = "50% \"of\" $HOME \\ ; 'ñ'\n[Service]"
      const unit: ServiceUnit = {
        name,
        program: process.execPath,
        args: [join(import.meta.dirname, "programs/served.ts"), folder, odd, ";", ""],
        cwd: platform.home,
        env: { PATH: "/usr/bin:/bin", ODD: odd },
        logPath: join(folder, "logs", "its.log")
      }
      const said = Effect.map(files.readIfThere(join(folder, "said")), (text) =>
        (text ?? "").split("\n").filter((line) => line !== "").map((line) => JSON.parse(line) as Said))
      const starts = Effect.map(said, (all) => all.filter(({ what }) => what === "started"))
      const until = <A, E, R>(look: Effect.Effect<A, E, R>, isIt: (now: A) => boolean) =>
        Effect.repeat(look, { until: isIt, schedule: Schedule.spaced("100 millis") })
      const state = platform.serviceState(name)
      const isGone = (pid: number) => Effect.map(processes.identify(pid), (one) => one === undefined)

      // ---- it arrives as it was written
      yield* platform.installService(unit)
      const [first] = yield* until(starts, (all) => all.length === 1)
      expect(first).toMatchObject({ args: [odd, ";", ""], env: odd, cwd: platform.home })
      expect(yield* state).toEqual({ installed: true, running: true, pid: first!.pid })
      yield* until(files.readIfThere(unit.logPath), (text) => text?.includes("this goes to the log") === true)
      const { path } = yield* platform.serviceFile(unit)
      // It says each line that it does not understand, with the file. Of the other units of the system too
      expect(spawnSync("systemd-analyze", ["--user", "verify", path], { encoding: "utf8" }).stderr).not.toContain(label)
      expect(existsSync(`/var/lib/systemd/linger/${execFileSync("id", ["-un"], { encoding: "utf8" }).trim()}`)).toBe(true)
      // The limit is of its cgroup, where the kernel lets a user put one
      const cgroup = /^0::(.*)$/m.exec(readFileSync(`/proc/${first!.pid}/cgroup`, "utf8"))?.[1]
      expect(cgroup).toContain(label)
      expect(Number(readFileSync(`/sys/fs/cgroup${cgroup}/memory.max`, "utf8"))).toBeGreaterThan(0)

      // ---- it comes back when it fails, also by a signal
      yield* files.write(join(folder, "end-with"), "1")
      const second = (yield* until(starts, (all) => all.length === 2))[1]!
      expect(yield* isGone(first!.child!)).toBe(true)
      process.kill(second.pid, "SIGKILL")
      const third = (yield* until(starts, (all) => all.length === 3))[2]!

      // ---- only it is told to end, and what it left is ended after it
      yield* platform.stopService(name)
      expect(yield* state).toEqual({ installed: true, running: false })
      expect((yield* said).slice(-1)).toMatchObject([{ what: "asked to end", pid: third.pid }])
      expect(yield* isGone(third.child!)).toBe(true)

      // ---- what ends with 0 was asked to
      yield* platform.startService(name)
      const fourth = (yield* until(starts, (all) => all.length === 4))[3]!
      yield* files.write(join(folder, "end-with"), "0")
      yield* until(isGone(fourth.pid), (gone) => gone)
      // systemd says it at once if it is going to start it again
      const after = yield* until(
        Effect.map(processes.run("systemctl", ["--user", "show", label, "--property=ActiveState", "--value"], {
          env: { XDG_RUNTIME_DIR: `/run/user/${process.getuid!()}` }
        }), ({ stdout }) => stdout.trim()),
        (now) => now !== "active" && now !== "deactivating"
      )
      expect(after).toBe("inactive")

      yield* platform.removeService(name)
      expect(yield* state).toEqual({ installed: false, running: false })
      expect(existsSync(path)).toBe(false)
    }).pipe(Effect.scoped, Effect.provide([layerSystem, layerPlatformLinux])), 120_000)
})
