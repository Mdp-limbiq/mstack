import { Effect, Schedule } from "effect"
import { dirname, join } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { Files, Processes } from "../../core/services/platform.ts"
import type { ServiceState, ServiceUnit } from "../../core/services/platform.ts"
import { printPlist } from "./plist.ts"

// The services of the user in launchd: one file in `~/Library/LaunchAgents` for each, that the system reads when the
// person signs in.

const labelOf = (name: string) => `com.mstack.${name}`

/** In seconds, before launchd kills what does not end. `supervise` ends dsh first, that has ten for itself. */
const toEnd = 60

export const plistOf = ({ args, cwd, env, logPath, name, program }: ServiceUnit): string =>
  printPlist({
    Label: labelOf(name),
    ProgramArguments: [program, ...args],
    WorkingDirectory: cwd,
    EnvironmentVariables: Object.fromEntries(Object.entries(env).sort(([a], [b]) => (a < b ? -1 : 1))),
    RunAtLoad: true,
    // One that ends with 0 was asked to: `supervise --stop` stays stopped
    KeepAlive: { SuccessfulExit: false },
    ExitTimeOut: toEnd,
    // With any other type the system slows its processor and its disk, and all the checks run under it
    ProcessType: "Interactive",
    StandardOutPath: logPath,
    StandardErrorPath: logPath
  })

export interface Launchd {
  readonly home: string
  /** The home that the system has for this user, whatever `HOME` says. */
  readonly realHome: string
  readonly uid: number
}

export const launchd = Effect.fnUntraced(function*({ home, realHome, uid }: Launchd) {
  const files = yield* Files
  const processes = yield* Processes
  const domain = `gui/${uid}`
  const targetOf = (name: string) => `${domain}/${labelOf(name)}`
  const pathOf = (name: string) => join(home, "Library", "LaunchAgents", `${labelOf(name)}.plist`)

  /** launchd is one for the user: from another home its services would be seen, and taken for the ones of this one. */
  const launchctl = (...args: ReadonlyArray<string>) =>
    home === realHome
      ? processes.run("/bin/launchctl", args, { env: { LC_ALL: "C" }, timeout: "30 seconds" })
      : Effect.fail(new Unavailable({ needs: "launchd", says: `HOME is ${home}, and the one of this user is ${realHome}` }))
  const must = Effect.fnUntraced(function*(...args: ReadonlyArray<string>) {
    const { exitCode, stderr, stdout } = yield* launchctl(...args)
    if (exitCode === 0) return
    return yield* new Unavailable({ needs: `launchctl ${args.join(" ")}`, says: (stderr || stdout).trim() || `it ended with ${exitCode}` })
  })

  /** What launchd says of it, or undefined when it has none with that name. */
  const loaded = Effect.fnUntraced(function*(name: string) {
    const { exitCode, stderr, stdout } = yield* launchctl("print", targetOf(name))
    if (exitCode === 0) return stdout
    if (/could not find/i.test(stderr + stdout)) return undefined
    return yield* new Unavailable({ needs: "launchd", says: (stderr || stdout).trim() || `it ended with ${exitCode}` })
  })

  const serviceState = Effect.fnUntraced(function*(name: string): Effect.fn.Return<ServiceState, Unavailable> {
    const text = yield* loaded(name)
    const kept = yield* files.info(pathOf(name)).pipe(Effect.mapError((error) => new Unavailable({ needs: error.path, says: error.why })))
    const pid = Number(/^\s*pid = (\d+)$/m.exec(text ?? "")?.[1])
    return { installed: kept !== undefined, running: pid > 0, ...(pid > 0 ? { pid } : {}) }
  })

  /** It answers before the program ended, and the name is taken until then. */
  const unload = Effect.fnUntraced(function*(name: string) {
    if ((yield* loaded(name)) === undefined) return
    const { exitCode, stderr } = yield* launchctl("bootout", targetOf(name))
    yield* loaded(name).pipe(
      Effect.repeat({ until: (now) => now === undefined, schedule: Schedule.spaced("250 millis") }),
      Effect.timeoutOrElse({
        duration: `${toEnd + 10} seconds`,
        orElse: () => Effect.fail(new Unavailable({ needs: targetOf(name), says: `it did not end. launchctl ended with ${exitCode}: ${stderr.trim()}` }))
      })
    )
  })

  const load = Effect.fnUntraced(function*(name: string) {
    // Who turned it off once would not see it start, and launchd remembers that also when its file is another one
    yield* must("enable", targetOf(name))
    // For a moment after another one with the same name ended, it answers "Input/output error"
    yield* must("bootstrap", domain, pathOf(name)).pipe(Effect.retry({ schedule: Schedule.spaced("1 second"), times: 5 }))
  })

  return {
    serviceState,
    serviceFile: (unit: ServiceUnit) => Effect.succeed({ path: pathOf(unit.name), content: plistOf(unit) }),
    installService: Effect.fnUntraced(function*(unit: ServiceUnit) {
      yield* unload(unit.name)
      // launchd makes the file and not its folder, and does not start it without one
      yield* files.makeFolder(dirname(unit.logPath), 0o700)
      yield* files.write(pathOf(unit.name), plistOf(unit), 0o644)
      yield* load(unit.name)
    }),
    removeService: Effect.fnUntraced(function*(name: string) {
      yield* unload(name)
      yield* files.remove(pathOf(name))
    }),
    startService: Effect.fnUntraced(function*(name: string) {
      if (!(yield* serviceState(name)).installed) {
        return yield* new Unavailable({ needs: labelOf(name), says: "it is not installed. `mstack setup --install` does it" })
      }
      if ((yield* loaded(name)) === undefined) yield* load(name)
      else yield* must("kickstart", targetOf(name))
    }),
    // Its file stays, so it is there again when the person signs in
    stopService: unload
  }
})
