import { Context, Effect, Layer } from "effect"
import { availableParallelism, homedir, userInfo } from "node:os"
import { join } from "node:path"
import { Files, Platform, Processes } from "../../core/services/platform.ts"
import { layer as files } from "../files.ts"
import { layer as processes } from "../process.ts"
import { bubblewrapLacks } from "./bubblewrap.ts"
import { isLocalDisk } from "./disk.ts"
import { loadNow, memoryNow } from "./memory.ts"
import { open } from "./open.ts"
import type { Screen } from "./open.ts"
import { keepAwake, pluggedIn } from "./power.ts"
import { systemReads } from "./reads.ts"
import type { Reads } from "./reads.ts"
import { systemd } from "./systemd.ts"
import { timeZone } from "./time-zone.ts"

export interface Whose {
  readonly home: string
  readonly realHome: string
  readonly user: string
  readonly uid: number
  /** What Linux says in its files. */
  readonly reads: Reads
  readonly cores: number
  /** The variables that say whether there is a screen. */
  readonly screen: Screen
}

/** Over the files and the programs of the system that somebody gives: a test gives ones that say what a server says. */
export const platformLinux = ({ cores, home, reads, realHome, screen, uid, user }: Whose) =>
  Layer.effect(Platform, Effect.gen(function*() {
    // By name: the whole context has the scope of this layer too, and it would take the place of the one of who calls
    const its = Context.make(Processes, yield* Processes).pipe(Context.add(Files, yield* Files))
    const mstackHome = join(home, ".mstack")
    const services = yield* systemd({ home, realHome, mstackHome, uid, user, reads })
    return Platform.of({
      system: "linux",
      home,
      mstackHome,
      timeZone: timeZone(reads),
      memory: memoryNow(reads),
      load: loadNow(reads, cores),
      pluggedIn: pluggedIn(reads),
      keepAwake: (why) => Effect.provideContext(keepAwake(reads, why), its),
      sandbox: Effect.provideContext(bubblewrapLacks(reads), its),
      isLocalDisk: (path) => Effect.provideContext(isLocalDisk(reads, path), its),
      open: (target) => Effect.provideContext(open(target, screen), its),
      ...services
    })
  }))

export const layerPlatformLinux: Layer.Layer<Platform> = Layer.suspend(() => {
  const { homedir: realHome, uid, username: user } = userInfo()
  return platformLinux({ home: homedir(), realHome, user, uid, reads: systemReads, cores: availableParallelism(), screen: process.env })
}).pipe(Layer.provide(Layer.merge(processes, files)))
