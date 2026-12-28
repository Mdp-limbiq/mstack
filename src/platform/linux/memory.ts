import { Effect } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"
import type { LoadNow, MemoryNow } from "../../core/services/platform.ts"
import { limitsOf } from "./cgroup.ts"
import type { Limits } from "./cgroup.ts"
import type { Reads } from "./reads.ts"

/** Of the last ten seconds, in how many of each hundred somebody, or everybody, waited for memory. */
export interface Stalls {
  readonly some: number
  readonly full: number
}

/** `/proc/pressure/memory`. Undefined when the kernel does not count it: it was built without it, or started with it off. */
export const parseStalls = (text: string | undefined): Stalls | undefined => {
  const [some, full] = ["some", "full"].map((name) => new RegExp(`^${name} avg10=(\\d+(?:\\.\\d+)?) `, "m").exec(text ?? "")?.[1])
  return some === undefined ? undefined : { some: Number(some), full: Number(full ?? 0) }
}

/**
 * Two signs, and the worse one counts, because each one misses something. With no swap, the waits come only when there is
 * nothing left. And with a lot of swap there may be free memory while programs wait for what was moved to the disk.
 *
 * `some` begins where a Mac in normal use says it, about an eighth free. `high` is when everybody stopped for a second of the last
 * ten, or when only a twentieth is free: that is near the point where the kernel kills a program.
 */
export const pressureOf = (freePart: number, stalls: Stalls | undefined): MemoryNow["pressure"] => {
  const { full, some } = stalls ?? { full: 0, some: 0 }
  if (full >= 10 || freePart < 1 / 20) return "high"
  return some >= 10 || freePart < 1 / 8 ? "some" : "none"
}

export const parseMemory = (meminfo: string, stalls: string | undefined, limits: Limits): MemoryNow | undefined => {
  const bytes = (name: string) => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, "m").exec(meminfo)?.[1]) * 1024
  const total = Math.min(bytes("MemTotal"), limits.memory ?? Infinity)
  // `MemFree` leaves out what only holds copies of files, and that a program takes at once
  const free = Math.min(bytes("MemAvailable"), limits.left ?? Infinity, total)
  return Number.isNaN(free) || !(total > 0) ? undefined : { total, free, pressure: pressureOf(free / total, parseStalls(stalls)) }
}

export const memoryNow = Effect.fnUntraced(function*(reads: Reads) {
  const [meminfo, stalls, limits] = yield* Effect.all([reads.text("/proc/meminfo"), reads.text("/proc/pressure/memory"), limitsOf(reads)])
  return parseMemory(meminfo ?? "", stalls, limits) ??
    (yield* new Unavailable({ needs: "the memory of this computer", says: "/proc/meminfo says something else" }))
})

/** `cores`: the ones that this process may use, as Node says it. Part of one more is not one more. */
export const loadNow = Effect.fnUntraced(function*(reads: Reads, cores: number) {
  const text = yield* reads.text("/proc/loadavg")
  const lastMinute = /^(\d+(?:\.\d+)?) /.exec(text ?? "")?.[1]
  if (lastMinute === undefined) return yield* new Unavailable({ needs: "the load of this computer", says: "/proc/loadavg says something else" })
  const allowed = (yield* limitsOf(reads)).cores ?? Infinity
  return { cores: Math.max(1, Math.floor(Math.min(cores, allowed))), lastMinute: Number(lastMinute) } satisfies LoadNow
})
