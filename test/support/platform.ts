import { Context, Effect, Layer } from "effect"
import { join } from "node:path"
import { Unavailable } from "../../src/core/schema/errors.ts"
import { Platform } from "../../src/core/services/platform.ts"
import type { LoadNow, MemoryNow, ServiceUnit } from "../../src/core/services/platform.ts"

// A computer that is as the test says, and that a test can change while a program looks at it.

export interface ComputerNow {
  timeZone: string
  memory: MemoryNow
  load: LoadNow
  pluggedIn: boolean
  /** Folders that are on another computer. All that is inside them is too. */
  networkFolders: ReadonlyArray<string>
}

/** What a test changes, and what it sees that a program did. */
export class Computer extends Context.Service<Computer, {
  readonly set: (values: Partial<ComputerNow>) => Effect.Effect<void>
  /** Why it has to stay awake now, once for each one that asks. */
  readonly awake: () => ReadonlyArray<string>
  readonly opened: ReadonlyArray<string>
  readonly services: ReadonlyMap<string, { readonly unit: ServiceUnit; readonly running: boolean }>
}>()("test/Computer") {}

export interface PlatformOptions extends Partial<ComputerNow> {
  /** The one of a world: `world.home`. */
  readonly home: string
  readonly system?: "macos" | "linux"
}

const gigabyte = 1024 ** 3

const make = ({ home, system = "macos", ...values }: PlatformOptions) => {
  const now: ComputerNow = {
    timeZone: "America/Argentina/Buenos_Aires",
    memory: { total: 48 * gigabyte, free: 24 * gigabyte, pressure: "none" },
    load: { cores: 10, lastMinute: 1 },
    pluggedIn: true,
    networkFolders: [],
    ...values
  }
  const awake: Array<string> = []
  const opened: Array<string> = []
  const services = new Map<string, { readonly unit: ServiceUnit; readonly running: boolean }>()

  const run = (name: string, running: boolean) =>
    Effect.suspend(() => {
      const known = services.get(name)
      if (known === undefined) return Effect.fail(new Unavailable({ needs: name, says: "it is not installed" }))
      return Effect.sync(() => void services.set(name, { ...known, running }))
    })

  const platform = Platform.of({
    system,
    home,
    mstackHome: join(home, ".mstack"),
    timeZone: Effect.sync(() => now.timeZone),
    memory: Effect.sync(() => now.memory),
    load: Effect.sync(() => now.load),
    pluggedIn: Effect.sync(() => now.pluggedIn),
    keepAwake: (why) =>
      Effect.acquireRelease(Effect.sync(() => void awake.push(why)), () =>
        Effect.sync(() => void awake.splice(awake.indexOf(why), 1))),
    sandbox: Effect.succeed(undefined),
    isLocalDisk: (path) => Effect.sync(() => !now.networkFolders.some((folder) => `${path}/`.startsWith(`${folder}/`))),
    serviceFile: (unit) => Effect.succeed({ path: join(home, "services", unit.name), content: JSON.stringify(unit, null, 2) }),
    installService: (unit) => Effect.sync(() => void services.set(unit.name, { unit, running: true })),
    removeService: (name) => Effect.sync(() => void services.delete(name)),
    startService: (name) => run(name, true),
    stopService: (name) => run(name, false),
    serviceState: (name) =>
      Effect.sync(() => ({ installed: services.has(name), running: services.get(name)?.running ?? false })),
    open: (target) => Effect.sync(() => void opened.push(target))
  })

  const computer = Computer.of({
    set: (next) => Effect.sync(() => void Object.assign(now, next)),
    awake: () => [...awake],
    opened,
    services
  })
  return Context.make(Platform, platform).pipe(Context.add(Computer, computer))
}

/** `Platform` in memory, and `Computer` to change it. Each one that is built starts anew. */
export const layerPlatform = (options: PlatformOptions) => Layer.effectContext(Effect.sync(() => make(options)))
