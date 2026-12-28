import { Context, Effect, Layer, Schema } from "effect"
import { readlink } from "node:fs/promises"
import { availableParallelism, homedir, loadavg, totalmem, userInfo } from "node:os"
import { isAbsolute, join } from "node:path"
import { Unavailable } from "../../core/schema/errors.ts"
import { TimeZone } from "../../core/schema/ids.ts"
import { Files, Platform, Processes } from "../../core/services/platform.ts"
import type { MemoryNow } from "../../core/services/platform.ts"
import { layer as files } from "../files.ts"
import { layer as processes } from "../process.ts"
import { isLocalDisk } from "./disk.ts"
import { launchd } from "./launchd.ts"
import { keepAwake, pluggedIn } from "./power.ts"

const pressures: Readonly<Record<string, MemoryNow["pressure"]>> = { "1": "none", "2": "some", "4": "high" }

/**
 * `vm_stat` counts pages. What is taken is what the Activity Monitor adds: the memory of the programs, what the system
 * cannot move, and what holds the compressed one.
 */
export const parseMemory = (total: number, vmStat: string, level: string): MemoryNow | undefined => {
  const pageSize = Number(/page size of (\d+) bytes/.exec(vmStat)?.[1])
  const pages = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+)\\.$`, "m").exec(vmStat)?.[1])
  const taken = pages("Anonymous pages") - pages("Pages purgeable") + pages("Pages wired down") +
    pages("Pages occupied by compressor")
  const free = Math.max(0, total - taken * pageSize)
  const pressure = pressures[level.trim()]
  return Number.isNaN(free) || pressure === undefined ? undefined : { total, free, pressure }
}

const memory = Effect.gen(function*() {
  const { run } = yield* Processes
  const print = (program: string, args: ReadonlyArray<string>) =>
    Effect.map(run(program, args, { env: { LC_ALL: "C" }, timeout: "10 seconds" }), ({ stdout }) => stdout)
  const [vmStat, level] = yield* Effect.all([
    print("/usr/bin/vm_stat", []),
    print("/usr/sbin/sysctl", ["-n", "kern.memorystatus_vm_pressure_level"])
  ], { concurrency: 2 })
  return parseMemory(totalmem(), vmStat, level) ??
    (yield* new Unavailable({ needs: "the memory of this computer", says: "vm_stat or sysctl answered something else" }))
})

const isZone = Schema.is(TimeZone)

/** Looked at each time: a program that runs for weeks goes on a trip with its owner. */
const timeZone = Effect.promise(async () => {
  const given = process.env["TZ"]?.replace(/^:/, "")
  if (isZone(given)) return given
  const file = await readlink("/etc/localtime").catch(() => "")
  const zone = file.split("/zoneinfo/")[1]
  return isZone(zone) ? zone : Intl.DateTimeFormat().resolvedOptions().timeZone
})

/** Only what the system takes for a page or a file, and never for an option of its own. */
const open = Effect.fnUntraced(function*(target: string) {
  if (!isAbsolute(target) && !/^(https?|file):\/\//.test(target)) {
    return yield* new Unavailable({ needs: target, says: "it is not a page or the whole path of a file" })
  }
  const { exitCode, stderr } = yield* (yield* Processes).run("/usr/bin/open", [target], { timeout: "30 seconds" })
  if (exitCode !== 0) return yield* new Unavailable({ needs: target, says: stderr.trim() || `\`open\` ended with ${exitCode}` })
})

export interface Whose {
  readonly home: string
  readonly realHome: string
}

/** Over the programs of the system that somebody gives: a test gives ones that only write down what they were asked. */
export const platformMacos = ({ home, realHome }: Whose) =>
  Layer.effect(Platform, Effect.gen(function*() {
    // By name: the whole context has the scope of this layer too, and it would take the place of the one of who calls
    const its = Context.make(Processes, yield* Processes).pipe(Context.add(Files, yield* Files))
    const services = yield* launchd({ home, realHome, uid: process.getuid!() })
    return Platform.of({
      system: "macos",
      home,
      mstackHome: join(home, ".mstack"),
      timeZone,
      memory: Effect.provideContext(memory, its),
      load: Effect.sync(() => ({ cores: availableParallelism(), lastMinute: loadavg()[0]! })),
      pluggedIn: Effect.provideContext(pluggedIn, its),
      keepAwake: () => Effect.provideContext(keepAwake, its),
      sandbox: Effect.succeed(undefined),
      isLocalDisk: (path) => Effect.provideContext(isLocalDisk(home, path), its),
      open: (target) => Effect.provideContext(open(target), its),
      ...services
    })
  }))

export const layerPlatformMacos: Layer.Layer<Platform> = Layer.suspend(() => platformMacos({ home: homedir(), realHome: userInfo().homedir })).pipe(
  Layer.provide(Layer.merge(processes, files))
)
