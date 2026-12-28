import { Context, Deferred, Effect, Layer, Stream } from "effect"
import { existsSync, mkdirSync, readFileSync, symlinkSync } from "node:fs"
import { dirname, join } from "node:path"
import { Unavailable } from "../../../core/schema/errors.ts"
import { Platform, Processes } from "../../../core/services/platform.ts"
import type { RunResult } from "../../../core/services/platform.ts"
import { layer as files } from "../../files.ts"
import { platformLinux } from "../platform.ts"
import type { Reads } from "../reads.ts"
import { server } from "./server.ts"

// `systemctl`, `loginctl`, `systemd-inhibit`, `xdg-open` and `bwrap`, that write down what they were asked, and the files
// where Linux tells of itself. What the real ones do is tried on a Linux: test/linux.

interface Unit {
  /** As it was when systemd last read its file. */
  readonly text: string
  pid: number | undefined
}

/** What a test sees and changes. */
export class Linux extends Context.Service<Linux, {
  /** Each command, with its arguments. What systemd was only asked to say is not here. */
  readonly asked: Array<string>
  /** The files of the system, by their whole path. A folder is known by what is in it. */
  readonly files: Map<string, string>
  readonly links: Map<string, string>
  readonly units: Map<string, Unit>
  /** The ones that run, with the text that they were started with. */
  readonly runs: Map<string, string>
  /** The ones that ended and wait to start again: `activating`, with no process. */
  readonly waiting: Set<string>
  /** What each of these programs says when it fails, that many times. By its name, or by the verb of `systemctl`. */
  readonly refuses: Map<string, { readonly says: string; readonly code?: number; left: number }>
  version: number
  /** The `systemd-inhibit` that are running, and how to end one of them. */
  readonly awake: Map<number, Effect.Effect<void>>
  /** When systemd starts one: its text. */
  onStart: (text: string) => void
  /** Whether what it started goes on, looked at each time. */
  goesOn: (text: string) => boolean
  has: ReadonlyArray<string>
}>()("test/Linux") {}

const done = (stdout = ""): RunResult => ({ exitCode: 0, stdout, stderr: "" })
const failed = (exitCode: number, stderr: string): RunResult => ({ exitCode, stdout: "", stderr: `${stderr}\n` })

const systemctl = (linux: Linux["Service"], folder: string, [verb = "", name = ""]: ReadonlyArray<string>): RunResult => {
  const file = join(folder, name)
  const its = linux.units.get(name)
  switch (verb) {
    case "--version":
      return done(`systemd ${linux.version} (${linux.version}.4-1)\n+PAM +AUDIT +SELINUX\n`)
    case "show": {
      if (its?.pid !== undefined && !linux.goesOn(linux.runs.get(name)!)) {
        its.pid = undefined
        linux.runs.delete(name)
      }
      return done(`MainPID=${its?.pid ?? 0}\nActiveState=${linux.waiting.has(name) ? "activating" : its?.pid === undefined ? "inactive" : "active"}\n`)
    }
    case "daemon-reload":
      for (const [one, unit] of linux.units) if (!existsSync(join(folder, one)) && unit.pid === undefined) linux.units.delete(one)
      return done()
    case "enable": {
      if (!existsSync(file)) return failed(1, `Failed to enable unit: Unit ${name} does not exist`)
      const link = join(folder, "default.target.wants", name)
      mkdirSync(dirname(link), { recursive: true })
      if (!existsSync(link)) symlinkSync(file, link)
      return done()
    }
    case "start": {
      if (!existsSync(file)) return failed(5, `Failed to start ${name}: Unit ${name} not found.`)
      if (its?.pid !== undefined) return done()
      // Without `daemon-reload` it goes on with what it read before
      const wasRead = linux.asked.findLastIndex((one) => one.endsWith(" daemon-reload")) > linux.asked.findLastIndex((one) => one.endsWith(` stop ${name}`))
      const text = its === undefined || wasRead ? readFileSync(file, "utf8") : its.text
      linux.units.set(name, { text, pid: 4000 + linux.units.size })
      linux.runs.set(name, text)
      linux.onStart(text)
      return done()
    }
    case "stop":
      if (its !== undefined) its.pid = undefined
      linux.runs.delete(name)
      linux.waiting.delete(name)
      return done()
    default:
      return done()
  }
}

export const layerLinux = (home: string, { realHome = home, screen = {} }: { readonly realHome?: string; readonly screen?: Readonly<Record<string, string>> } = {}) => {
  const linux = Linux.of({
    asked: [],
    files: new Map(Object.entries(server)),
    links: new Map([["/etc/localtime", "/usr/share/zoneinfo/America/Santiago"]]),
    units: new Map(),
    runs: new Map(),
    waiting: new Set(),
    refuses: new Map(),
    version: 257,
    awake: new Map(),
    onStart: () => {},
    goesOn: () => true,
    has: ["bwrap", "systemctl", "loginctl"]
  })
  const reads: Reads = {
    text: (path) => Effect.sync(() => linux.files.get(path)),
    names: (folder) =>
      Effect.sync(() => [...new Set([...linux.files.keys()].filter((path) => path.startsWith(`${folder}/`)).map((path) => path.slice(folder.length + 1).split("/")[0]!))]),
    link: (path) => Effect.sync(() => linux.links.get(path))
  }
  const refusal = (name: string): RunResult | undefined => {
    const its = linux.refuses.get(name)
    if (its === undefined || its.left <= 0) return undefined
    its.left--
    return failed(its.code ?? 1, its.says)
  }
  const processes = Processes.of({
    which: (program: string) => Effect.sync(() => linux.has.includes(program) ? `/usr/bin/${program}` : undefined),
    run: (program: string, args: ReadonlyArray<string>) =>
      program === "loginctl" && !linux.has.includes(program)
        ? Effect.fail(new Unavailable({ needs: program, says: "spawn loginctl ENOENT" }))
        : Effect.sync(() => {
            const rest = program === "systemctl" ? args.slice(2) : args
            if (!["show", "--version", "show-environment"].includes(rest[0]!)) linux.asked.push([program, ...args].join(" "))
            const no = refusal(program === "systemctl" ? rest[0]! : program)
            if (no !== undefined) return no
            if (program === "systemctl") return systemctl(linux, join(home, ".config/systemd/user"), rest)
            if (program === "loginctl") {
              const path = `/var/lib/systemd/linger/${args[2]}`
              if (args[1] === "enable-linger") linux.files.set(path, "")
              else linux.files.delete(path)
            }
            return done()
          }),
    start: (program: string, args: ReadonlyArray<string>) =>
      Effect.gen(function*() {
        const exitCode = yield* Deferred.make<number>()
        const pid = 9000 + linux.asked.push([program, ...args].join(" "))
        const no = refusal(program)
        const end = Effect.sync(() => void linux.awake.delete(pid)).pipe(Effect.andThen(Deferred.succeed(exitCode, no?.exitCode ?? 0)), Effect.asVoid)
        yield* Effect.acquireRelease(Effect.sync(() => void linux.awake.set(pid, end)), () => end)
        if (no !== undefined) yield* end
        return { pid, startedAt: "now", group: pid, stdout: Stream.empty, stderr: Stream.empty, exitCode: Deferred.await(exitCode), write: () => Effect.void, end }
      })
  } as Partial<Processes["Service"]> as Processes["Service"])
  return platformLinux({ home, realHome, user: "ana", uid: 1000, reads, cores: 8, screen }).pipe(
    Layer.provideMerge(Layer.merge(Layer.succeed(Linux, linux), Layer.succeed(Processes, processes))),
    Layer.provide(files)
  ) satisfies Layer.Layer<Platform | Linux | Processes>
}
