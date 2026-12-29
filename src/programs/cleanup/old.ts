import { Effect } from "effect"
import { join } from "node:path"
import type { ProgramError } from "../../core/program/contract.ts"
import type { Place } from "../../core/program/place.ts"
import { Files } from "../../core/services/platform.ts"
import type { FileFailed, Git } from "../../core/services/platform.ts"
import type { Records } from "../../core/services/records.ts"
import type { Store } from "../../core/services/store.ts"
import { defaults } from "../../core/settings.ts"
import type { Workspaces } from "../../core/services/workspaces.ts"

// What every kind of old thing has in common: which ones there are, and how one of them goes.

/** One that may go. `take` looks again at whether something uses it, right before: false when something does. */
export interface Old<R> {
  readonly what: string
  readonly path: string
  readonly take: Effect.Effect<boolean, ProgramError, R>
  readonly why_left?: string
}

export type Needs = Files | Git | Place | Records | Store | Workspaces
/** The old ones of one kind. */
export type Find = (project: string, ages: Ages) => Effect.Effect<ReadonlyArray<Old<Needs>>, ProgramError, Needs>

const day = 86_400_000
const hour = 3_600_000

export interface Ages {
  /** Whether that hour, in milliseconds, is before what the project keeps. */
  readonly isOld: (at: number) => boolean
  readonly isPreparedOld: (at: number) => boolean
  readonly isLeft: (at: number) => boolean
}
export const agesAt = (now: number, retentionDays: number, orphanHours = defaults.kept.orphan_hours, preparedDays = defaults.kept.prepared_days): Ages => ({
  isOld: (at) => now - at > retentionDays * day,
  isPreparedOld: (at) => now - at > preparedDays * day,
  isLeft: (at) => now - at > orphanHours * hour
})

export const namesIn = Effect.fnUntraced(function*(folder: string) {
  const files = yield* Files
  return (yield* files.info(folder))?.kind === "folder" ? yield* files.list(folder) : []
})

/** When something in it was written for the last time. */
export const lastWrite = (path: string): Effect.Effect<number | undefined, FileFailed, Files> =>
  Effect.gen(function*() {
    const files = yield* Files
    const info = yield* files.info(path)
    if (info === undefined) return undefined
    const own = Date.parse(info.modifiedAt)
    if (info.kind !== "folder") return own
    const inside = yield* Effect.forEach(yield* files.list(path), (name) => lastWrite(join(path, name)))
    return Math.max(own, ...inside.map((at) => at ?? 0))
  })

/** The name of a folder that was moved aside is the hour when it was, with no `:`. */
export const hourOf = (name: string) => Date.parse(name.replace(/T(\d\d)-(\d\d)-/, "T$1:$2:"))
