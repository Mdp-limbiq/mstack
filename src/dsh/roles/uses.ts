import { Effect, Semaphore } from "effect"
import type { ToolServer } from "../../core/capabilities/index.ts"
import { Place } from "../../core/program/place.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { uuidV5 } from "../../core/schema/hash.ts"
import { ProjectName, Uuid } from "../../core/schema/ids.ts"
import { Processes } from "../../core/services/platform.ts"
import { MachineStore } from "../../core/services/store.ts"
import { startDevice, stopDevice } from "./devices.ts"

// What a computer has only some of: the simulators that fit in it, and its one screen. A session takes one with the first
// tool that needs it and lets it go at the end of its turn, because between turns it may wait for hours.

const places = Uuid.make("f0b1f6a0-52c3-5e0a-9a7d-7b6a2f1c8d34")
/** In MiB. Of a phone that was just started, and what a screen adds is nothing. */
const weights: Partial<Readonly<Record<string, number>>> = { "ios-simulator": 2048 }

interface Taken {
  readonly server: ToolServer
  readonly slot: Uuid
}
const taken = new Map<string, ReadonlyArray<Taken>>()
/** A turn that begins while the end of the last one lets go would find its own place taken. */
const oneAtOnce = Semaphore.makeUnsafe(1)

export const isOwnSimulator = ({ isOwn, need }: ToolServer) => need === "ios-simulator" && isOwn

/** The slot that it got, or undefined when others have them all. One whose process no longer exists is free. */
const takeSlot = Effect.fnUntraced(function*({ need, slots = 1 }: ToolServer) {
  const machine = yield* MachineStore
  const processes = yield* Processes
  const { name } = yield* (yield* Place).project
  const me = yield* processes.identify(process.pid)
  if (me === undefined) return yield* new Unavailable({ needs: "the process of dsh", says: "the system does not know it" })
  const ids = Array.from({ length: slots }, (_, at) => uuidV5(places, `${need}/${at}`))
  const dead = new Set<string>()
  for (const { id, pid, pid_started_at } of yield* machine.rows("slot", { purpose: "device" })) {
    if (ids.includes(id) && !(yield* processes.isAlive({ pid, startedAt: pid_started_at }))) dead.add(`${id} ${pid} ${pid_started_at}`)
  }
  return yield* machine.transaction((tx) =>
    Effect.gen(function*() {
      for (const id of ids) {
        const its = yield* tx.row("slot", { id })
        if (its !== undefined && !dead.has(`${id} ${its.pid} ${its.pid_started_at}`)) continue
        yield* tx.put("slot", {
          id,
          project: ProjectName.make(name),
          purpose: "device",
          weight: weights[need] ?? 1,
          port_base: null,
          pid: me.pid,
          pid_started_at: me.startedAt,
          at: tx.at
        })
        return id
      }
      return undefined
    }))
})
const freeSlot = Effect.fnUntraced(function*(slot: Uuid) {
  yield* (yield* MachineStore).transaction((tx) => tx.remove("slot", { id: slot }))
})

/** What the role is told when it cannot use it now, or undefined. */
export const take = Effect.fnUntraced(function*(session: string, server: ToolServer) {
  if (server.slots === undefined) return undefined
  const its = taken.get(session) ?? []
  if (its.some((one) => one.server.name === server.name)) return undefined
  const slot = yield* takeSlot(server)
  if (slot === undefined) {
    return `Another session is using ${server.need === "computer-use" ? "the screen" : `the ${server.need}`}, and this computer has ${server.slots} for all. Go on with something else and try again later. If nothing else is left, say in your report that you could not try it.`
  }
  if (isOwnSimulator(server)) yield* startDevice(session).pipe(Effect.onError(() => Effect.ignore(freeSlot(slot))))
  taken.set(session, [...its, { server, slot }])
  return undefined
}, oneAtOnce.withPermits(1))

/** At the end of its turn, and when it is closed. */
export const letGo = Effect.fnUntraced(function*(session: string) {
  const its = taken.get(session) ?? []
  taken.delete(session)
  for (const { server, slot } of its) {
    // The place is free also when the device does not want to stop: nobody else will ask it again
    if (isOwnSimulator(server)) yield* stopDevice(session).pipe(Effect.ignore({ log: "Warn" }))
    yield* freeSlot(slot)
  }
}, oneAtOnce.withPermits(1))
