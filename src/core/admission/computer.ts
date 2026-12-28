import { Clock, Effect, Exit } from "effect"
import { Platform } from "../services/platform.ts"

/** Many ask in the same moment, and each look at the memory runs two programs. */
const forAMoment = "1 second"
const muchTime = 2 * 60_000
/** Between two looks that are further apart than this, nobody knows how it was. */
const mostBetweenLooks = 60_000

/** The memory and the CPU of the computer, and since when it is short of memory. */
export const readComputer = Effect.gen(function*() {
  const platform = yield* Platform
  const high: { since: number | undefined; seen: number } = { since: undefined, seen: 0 }

  const look = Effect.gen(function*() {
    const memory = yield* platform.memory
    const now = yield* Clock.currentTimeMillis
    if (memory.pressure !== "high") high.since = undefined
    else if (high.since === undefined || now - high.seen > mostBetweenLooks) high.since = now
    high.seen = now
    return memory
  })
  const memory = yield* Effect.cachedWithTTL(look, (exit) => Exit.isSuccess(exit) ? forAMoment : 0)

  return {
    memory,
    load: platform.load,
    /** The pressure has been high for two minutes. */
    tight: Effect.gen(function*() {
      yield* memory
      return high.since !== undefined && (yield* Clock.currentTimeMillis) - high.since >= muchTime
    })
  }
})
export type Computer = Effect.Success<typeof readComputer>
