import { Effect } from "effect"
import { priorities } from "../schema/duties.ts"
import type { PriorityClass } from "../schema/duties.ts"
import { Unavailable } from "../schema/errors.ts"
import type { LoadNow, MemoryNow } from "../services/platform.ts"
import { defaults, settings } from "../settings.ts"

export type Limits = typeof defaults.admission
export const limits = settings.pipe(
  Effect.map(({ admission }) => admission),
  Effect.mapError((error) => new Unavailable({ needs: "mstack.yaml", says: error.message }))
)

const mebibyte = 1024 ** 2
export const inMebibytes = (bytes: number) => Math.ceil(bytes / mebibyte)

/** What may be reserved in all. The rest is of the system and of what else the owner has open. */
export const budgetOf = ({ total }: Pick<MemoryNow, "total">, { reserve_percent, reserve_mib } = defaults.admission): number =>
  Math.floor((total - Math.max(total * reserve_percent / 100, reserve_mib * mebibyte)) / mebibyte)

/** Until there are enough measured peaks, use the starting reservation. */
export const weightFrom = (peaks: ReadonlyArray<number>, { samples, initial_mib, percentile } = defaults.admission): number =>
  peaks.length < samples ? initial_mib : [...peaks].sort((a, b) => a - b)[Math.ceil(peaks.length * percentile / 100) - 1]!

/** One run may always start. */
export const mostRuns = ({ cores }: Pick<LoadNow, "cores">, rules = defaults.admission): number => Math.max(1, Math.floor(cores / rules.cores_per_run))
export const isLoaded = ({ cores, lastMinute }: LoadNow, rules = defaults.admission): boolean => lastMinute >= cores * rules.load_per_core

/** Anything that waited this long goes up one class, and one more each time. */
export const classAfter = (its: PriorityClass, waited: number, minutes = defaults.admission.promote_minutes): PriorityClass =>
  Math.max(priorities.ownerWaits, its - Math.floor(Math.max(0, waited) / (minutes * 60_000))) as PriorityClass
