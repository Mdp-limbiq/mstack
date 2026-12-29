import { Clock, Effect, Stream } from "effect"
import { Place } from "../../core/program/place.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { raiseFlag } from "../../core/duties/state/raise-flag.ts"
import { settingsOf } from "../../core/settings.ts"
import { leftHalfway, oldBusLogs, oldConversations, oldRunLogs, oldStores, oldTexts } from "./files.ts"
import { agesAt } from "./old.ts"
import type { Find, Needs, Old } from "./old.ts"
import { oldPrepared } from "./prepared.ts"
import { oldRefs, oldWorkspaces } from "./work.ts"

// `mstack cleanup`: each thing goes by itself, so one that was killed left the rest for the next one.

export interface Went {
  readonly what: string
  readonly path: string
  readonly removed: boolean
  readonly why_left?: string
}

/** The workspaces go last: what is saved from them is of today. */
const kinds: ReadonlyArray<Find> = [leftHalfway, oldBusLogs, oldStores, oldPrepared, oldRunLogs, oldConversations, oldTexts, oldRefs, oldWorkspaces]

const goes = Effect.fnUntraced(function*({ path, take, what, why_left }: Old<Needs>, dryRun: boolean) {
  if (why_left !== undefined) return [{ what, path, removed: false, why_left }]
  if (dryRun) return [{ what, path, removed: false }] satisfies ReadonlyArray<Went>
  return yield* take.pipe(
    // Somebody began to use it since it was looked for
    Effect.map((removed): ReadonlyArray<Went> => removed ? [{ what, path, removed }] : []),
    Effect.catch((error) =>
      Effect.gen(function*() {
        const why_left = error.message
        if (what === "workspace") {
          yield* raiseFlag(yield* Store, {
            facts: ["cleanup", path, why_left],
            subject: "cleanup",
            text: `The folder ${path} is older than what the project keeps, and it stays: ${why_left}\n\n` +
              "Look at what it has. What is worth something goes in a commit of a change, and then the folder can be deleted."
          })
        }
        return [{ what, path, removed: false, why_left }]
      })
    )
  )
})

export const cleanup = (dryRun: boolean) =>
  Stream.unwrap(Effect.gen(function*() {
    const { path } = yield* (yield* Place).project
    const records = yield* Records
    const { retention_days } = (yield* records.get("project")).value.header
    const { kept } = settingsOf(yield* records.mstackYaml(), retention_days)
    const ages = agesAt(yield* Clock.currentTimeMillis, kept.retention_days, kept.orphan_hours, kept.prepared_days)
    return Stream.fromIterable(kinds).pipe(
      Stream.flatMap((find) => Stream.fromIterableEffect(find(path, ages))),
      Stream.flatMap((old) => Stream.fromIterableEffect(goes(old, dryRun)))
    )
  }))
