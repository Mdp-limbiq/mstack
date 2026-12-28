import { Effect, Schedule } from "effect"
import { dirname, join } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import type { ServiceState, ServiceUnit } from "../../core/services/platform.ts"
import { linger } from "./linger.ts"
import type { Linger } from "./linger.ts"
import { plainPath, toEnd, unitOf } from "./unit-file.ts"

// The services of the user in systemd: one file in `~/.config/systemd/user` for each, and a link in the folder of what
// starts with the user.

const labelOf = (name: string) => `mstack@${name}.service`
const isLabel = (name: string) => /^mstack@.+\.service$/.test(name)

/** The first that has all that a unit of these says. */
const oldest = 244

export interface Systemd extends Linger {
  readonly home: string
  /** The home that the system has for this user, whatever `HOME` says. */
  readonly realHome: string
  readonly uid: number
}

export const systemd = Effect.fnUntraced(function*({ home, mstackHome, reads, realHome, uid, user }: Systemd) {
  const files = yield* Files
  const processes = yield* Processes
  const { isOn, turnOff, turnOn } = yield* linger({ mstackHome, reads, user })
  const folder = join(home, ".config", "systemd", "user")
  const pathOf = (name: string) => join(folder, labelOf(name))
  const linkOf = (name: string) => join(folder, "default.target.wants", labelOf(name))

  /**
   * systemd is one for the user: from another home its services would be seen, and taken for the ones of this one. A shell that
   * is not of a session, as the one of `sudo -u` or of a container, does not know where it listens.
   */
  const systemctl = (...args: ReadonlyArray<string>) =>
    home === realHome
      ? processes.run("systemctl", ["--user", "--no-pager", ...args], {
        env: { LC_ALL: "C", XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus` },
        // It answers when the program ended
        timeout: `${toEnd + 30} seconds`
      })
      : Effect.fail(new Unavailable({ needs: "systemd", says: `HOME is ${home}, and the one of this user is ${realHome}` }))
  const must = Effect.fnUntraced(function*(...args: ReadonlyArray<string>) {
    const { exitCode, stderr, stdout } = yield* systemctl(...args)
    if (exitCode === 0) return stdout
    return yield* new Unavailable({ needs: `systemctl --user ${args.join(" ")}`, says: (stderr || stdout).trim() || `it ended with ${exitCode}` })
  })

  /** What systemd says of it. It answers also about one that it does not have. */
  const ask = Effect.fnUntraced(function*(name: string) {
    const text = yield* must("show", labelOf(name), "--property=ActiveState,MainPID")
    const { ActiveState: active, MainPID: pid } = Object.fromEntries(text.trim().split("\n").map((line) => line.split("=")))
    if (active === undefined || pid === undefined) {
      return yield* new Unavailable({ needs: labelOf(name), says: "systemctl answered something else" })
    }
    // One that waits to start again is `activating`, with no process
    return { pid: Number(pid), isOver: active === "inactive" || active === "failed" }
  })
  const isThere = (path: string) =>
    files.info(path).pipe(Effect.map((info) => info !== undefined), Effect.mapError((error) => new Unavailable({ needs: error.path, says: error.why })))

  /** `installed`: it is there also after the computer starts again, that takes its file, its link and the linger. */
  const serviceState = Effect.fnUntraced(function*(name: string): Effect.fn.Return<ServiceState, Unavailable> {
    const { pid } = yield* ask(name)
    const installed = (yield* isThere(pathOf(name))) && (yield* isThere(linkOf(name))) && (yield* isOn)
    return { installed, running: pid > 0, ...(pid > 0 ? { pid } : {}) }
  })

  const stop = Effect.fnUntraced(function*(name: string) {
    if (!(yield* ask(name)).isOver) yield* must("stop", labelOf(name))
  })

  const serviceFile = Effect.fnUntraced(function*(unit: ServiceUnit) {
    const [cwd, logPath] = [plainPath(unit.cwd), plainPath(unit.logPath)]
    if (cwd === undefined || logPath === undefined) {
      return yield* new Unavailable({ needs: labelOf(unit.name), says: `systemd cannot read the path ${JSON.stringify(cwd === undefined ? unit.cwd : unit.logPath)}` })
    }
    return { path: pathOf(unit.name), content: unitOf({ ...unit, cwd, logPath }) }
  })

  const serves = Effect.gen(function*() {
    const version = Number(/^systemd (\d+)/.exec(yield* must("--version"))?.[1])
    if (!(version >= oldest)) return yield* new Unavailable({ needs: `systemd ${oldest} or later`, says: `this computer has ${version || "one that does not say which it is"}` })
  })

  return {
    serviceState,
    serviceFile,
    installService: Effect.fnUntraced(function*(unit: ServiceUnit) {
      const { content, path } = yield* serviceFile(unit)
      yield* serves
      yield* turnOn
      // The systemd of a user with no session starts with the linger, and takes a moment to listen
      yield* must("show-environment").pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 10 }))
      yield* stop(unit.name)
      // systemd makes the file and not its folder, and does not start it without one
      yield* files.makeFolder(dirname(unit.logPath), 0o700)
      yield* files.write(path, content, 0o644)
      yield* must("daemon-reload")
      yield* must("enable", labelOf(unit.name))
      yield* must("start", labelOf(unit.name))
    }),
    removeService: Effect.fnUntraced(function*(name: string) {
      yield* stop(name)
      // By hand: `disable` says nothing of one whose file somebody deleted, and leaves its link
      yield* files.remove(linkOf(name))
      const others = yield* files.list(dirname(linkOf(name))).pipe(Effect.catch(() => Effect.succeed(undefined)))
      if (others?.length === 0) yield* files.remove(dirname(linkOf(name)))
      yield* files.remove(pathOf(name))
      yield* must("daemon-reload")
      // One that failed is remembered without its file. Of any other it says that it does not have it
      yield* Effect.ignore(systemctl("reset-failed", labelOf(name)))
      const left = yield* files.list(folder).pipe(Effect.catch(() => Effect.succeed([])))
      if (!left.some(isLabel)) yield* turnOff
    }),
    startService: Effect.fnUntraced(function*(name: string) {
      if (!(yield* serviceState(name)).installed) {
        return yield* new Unavailable({ needs: labelOf(name), says: "it is not installed. `mstack setup --install` does it" })
      }
      yield* must("start", labelOf(name))
    }),
    // Its link stays, so it is there again when the computer starts
    stopService: stop
  }
})
