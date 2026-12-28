import { Context, Deferred, Effect, Layer, Stream } from "effect"
import { Files, Platform, Processes } from "../../../core/services/platform.ts"
import type { RunResult } from "../../../core/services/platform.ts"
import { layer as files } from "../../files.ts"
import { platformMacos } from "../platform.ts"

// `launchctl`, `pmset`, `caffeinate` and `open`, that write down what they were asked and touch nothing of this Mac.

interface Loaded {
  readonly path: string
  pid: number | undefined
}

/** What a test sees and changes. */
export class Mac extends Context.Service<Mac, {
  /** Each command, with its arguments. What launchctl was only asked to print is not here. */
  readonly asked: Array<string>
  readonly loaded: Map<string, Loaded>
  /** The services that were taken out while their work went on. */
  readonly cut: Array<string>
  /** The `caffeinate` that are running, and how to end one of them. */
  readonly awake: Map<number, Effect.Effect<void>>
  /** `launchctl bootstrap` says this and fails, that many times. */
  refuses: { readonly says: string; left: number }
  /** It says this to whoever asks for a service, instead of what it knows. */
  silent: string | undefined
  /** When launchd starts one: its file. */
  onStart: (path: string) => void
  /** Whether what a file starts goes on, looked at each time. */
  goesOn: (path: string) => boolean
  power: string
  mounts: string
  df: string
}>()("test/Mac") {}

const done = (stdout = ""): RunResult => ({ exitCode: 0, stdout, stderr: "" })
const failed = (exitCode: number, stderr: string): RunResult => ({ exitCode, stdout: "", stderr })

const launchctl = (mac: Mac["Service"], [verb, first = "", second = ""]: ReadonlyArray<string>): RunResult => {
  const label = first.split("/").at(-1)!
  switch (verb) {
    case "print": {
      if (mac.silent !== undefined) return failed(125, mac.silent)
      const its = mac.loaded.get(label)
      if (its !== undefined && !mac.goesOn(its.path)) its.pid = undefined
      if (its === undefined) return failed(113, `Bad request.\nCould not find service "${label}" in domain for user gui: 501\n`)
      return done(`${first} = {\n\tactive count = 1\n\tpath = ${its.path}\n${its.pid === undefined ? "" : `\tpid = ${its.pid}\n`}}\n`)
    }
    case "bootstrap": {
      if (mac.refuses.left > 0) {
        mac.refuses.left--
        return failed(5, mac.refuses.says)
      }
      mac.loaded.set(second.split("/").at(-1)!.replace(/\.plist$/, ""), { path: second, pid: 4000 + mac.loaded.size })
      mac.onStart(second)
      return done()
    }
    case "bootout": {
      const its = mac.loaded.get(label)
      if (its?.pid !== undefined && mac.goesOn(its.path)) mac.cut.push(label)
      return mac.loaded.delete(label) ? done() : failed(3, "Boot-out failed: 3: No such process")
    }
    case "kickstart":
      mac.loaded.get(label)!.pid = 5000
      return done()
    default:
      return done()
  }
}

export const layerMac = (home: string, realHome = home): Layer.Layer<Platform | Mac | Processes> => {
  const make = Effect.sync(() => {
    const mac = Mac.of({
      asked: [],
      loaded: new Map(),
      cut: [],
      awake: new Map(),
      refuses: { says: "", left: 0 },
      silent: undefined,
      onStart: () => {},
      goesOn: () => true,
      power: "Now drawing from 'AC Power'\n",
      df: "Filesystem 512-blocks Used Available Capacity Mounted on\n/dev/disk3s5 10 5 5 50% /System/Volumes/Data\n",
      mounts: "/dev/disk3s5 on /System/Volumes/Data (apfs, local, journaled, nobrowse)\n"
    })
    const processes = Processes.of({
      run: (program: string, args: ReadonlyArray<string>) =>
        Effect.sync(() => {
          if (args[0] !== "print") mac.asked.push([program, ...args].join(" "))
          if (program === "/bin/launchctl") return launchctl(mac, args)
          return done(program === "/usr/bin/pmset" ? mac.power : program === "/bin/df" ? mac.df : program === "/sbin/mount" ? mac.mounts : "")
        }),
      start: (program: string, args: ReadonlyArray<string>) =>
        Effect.gen(function*() {
          const exitCode = yield* Deferred.make<number>()
          const pid = 9000 + mac.asked.push([program, ...args].join(" "))
          const end = Effect.sync(() => void mac.awake.delete(pid)).pipe(Effect.andThen(Deferred.succeed(exitCode, 0)), Effect.asVoid)
          yield* Effect.acquireRelease(Effect.sync(() => void mac.awake.set(pid, end)), () => end)
          return {
            pid, startedAt: "now", group: pid, stdout: Stream.empty, stderr: Stream.empty, exitCode: Deferred.await(exitCode), write: () => Effect.void, end
          }
        })
    } as Partial<Processes["Service"]> as Processes["Service"])
    return Context.make(Mac, mac).pipe(Context.add(Processes, processes))
  })
  return platformMacos({ home, realHome }).pipe(Layer.provideMerge(Layer.effectContext(make)), Layer.provide(files))
}
