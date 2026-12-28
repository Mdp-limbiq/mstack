import { Clock, Context, Effect, Layer, Schedule } from "effect"
import { randomUUID } from "node:crypto"
import { layerPlatform, layerSystem } from "../../platform/layer.ts"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Admission } from "../services/admission.ts"
import type { Ask } from "../services/admission.ts"
import { Records } from "../services/records.ts"
import { MachineStore, Store } from "../services/store.ts"
import { readComputer } from "./computer.ts"
import { removeDead, thisProject } from "./here.ts"
import { waitName } from "./line.ts"
import { roomForChange } from "./room.ts"
import { makeTake } from "./take.ts"

export { waitsForPlace } from "./sessions.ts"
export type { WaitingNow } from "./sessions.ts"

const make = Effect.gen(function*() {
  // By name: the whole context has the scope of this layer too, and it would take the place of the one of who asks
  const needs = Effect.provideContext(Context.make(MachineStore, yield* MachineStore).pipe(
    Context.add(Store, yield* Store),
    Context.add(Records, yield* Records),
    Context.add(Place, yield* Place)
  ))
  const computer = yield* readComputer
  const freeDead = yield* removeDead
  const { leaveLine, takeAs, wantOf } = yield* makeTake(computer, freeDead)

  /**
   * A turn is asked for again by the supervisor each time that it looks, so it stands in the line from the first time, by
   * its address. The ones that do not say it have one place for each class. A run of the checks or a product that only looks does not: whoever wants to wait uses `wait`.
   */
  const take = Effect.fnUntraced(function*(ask: Ask) {
    return yield* takeAs(ask, yield* wantOf(ask), ask.purpose === "session" ? { asker: ask.who ?? String(ask.class) } : undefined)
  })

  const wait = Effect.fnUntraced(function*(ask: Ask) {
    const wanted = yield* wantOf(ask)
    const asker = randomUUID()
    const since = yield* Clock.currentTimeMillis
    const name = waitName({ ...wanted, project: yield* thisProject }, asker)
    return yield* takeAs(ask, wanted, { asker, since }).pipe(
      // It is looked at again by the clock: a process that dies writes nothing, and neither does the load
      Effect.retry({ while: (error) => error._tag === "NotYet", schedule: Schedule.spaced("2 seconds") }),
      Effect.catchTag("NotYet", (error) => new Unavailable({ needs: "a place", says: error.says })),
      Effect.onError(() => leaveLine(name))
    )
  })

  return Admission.of({
    take: (ask) => needs(take(ask)),
    wait: (ask) => needs(wait(ask)),
    roomForChange: needs(roomForChange(computer, freeDead)),
    tight: computer.tight
  })
})

/** Who may start now, in the whole computer. Over the one that somebody gives: a test gives one with made-up numbers. */
export const layerAdmissionOver = Layer.effect(Admission, make)

/** Over this computer. */
export const layerAdmission = layerAdmissionOver.pipe(Layer.provide(Layer.merge(layerPlatform, layerSystem)))
