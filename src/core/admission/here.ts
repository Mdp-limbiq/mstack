import { Effect, Exit } from "effect"
import { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { ProjectName } from "../schema/ids.ts"
import { Processes } from "../services/platform.ts"
import type { ProcessId } from "../services/platform.ts"
import { MachineStore } from "../services/store.ts"

import type { Line } from "./line.ts"

// Who asks: this process, of this project.

export const thisProject = Effect.gen(function*() {
  return ProjectName.make((yield* (yield* Place).project).name)
}).pipe(Effect.mapError((error) => new Unavailable({ needs: "the project", says: error.message })))

/** It does not change while this lives. */
export const thisProcess = Effect.gen(function*() {
  const processes = yield* Processes
  let known: ProcessId | undefined
  return Effect.gen(function*() {
    known ??= yield* processes.identify(process.pid)
    return known ?? (yield* new Unavailable({ needs: "this process", says: "the system does not see it" }))
  })
})

export const isMine = ({ pid, startedAt }: ProcessId) => (slot: Line["slots"][number]) => slot.pid === pid && slot.pid_started_at === startedAt

/** A place whose process is no longer there is free. Many ask at once, and each look runs a program for each process. */
export const removeDead = Effect.gen(function*() {
  const machine = yield* MachineStore
  const processes = yield* Processes
  const look = Effect.gen(function*() {
    const slots = yield* machine.rows("slot")
    const each = new Map(slots.map(({ pid, pid_started_at }) => [`${pid} ${pid_started_at}`, { pid, startedAt: pid_started_at }]))
    const dead = new Set<string>()
    for (const [name, one] of each) if (!(yield* processes.isAlive(one))) dead.add(name)
    const ids = slots.filter(({ pid, pid_started_at }) => dead.has(`${pid} ${pid_started_at}`)).map(({ id }) => id)
    // The turns of a slot that is not there count for nothing, and the next one that writes removes them
    if (ids.length > 0) yield* machine.transaction((tx) => tx.remove("slot", { id: { in: ids } }))
  })
  return yield* Effect.cachedWithTTL(look, (exit) => Exit.isSuccess(exit) ? "1 second" : 0)
})

export type FreeDead = Effect.Success<typeof removeDead>
