import { Effect, Result } from "effect"
import type { RecordKindName } from "../schema/records/index.ts"
import { Records } from "../services/records.ts"
import type { RecordsError } from "../services/records.ts"

type Write = Parameters<Records["Service"]["write"]>[0]

/** What these programs decide from. Each one writes only some of them, so their `rev` alone does not hold it to the others. */
const family = ["architecture", "architecture-target", "architecture-stage", "architecture-point"] as const satisfies ReadonlyArray<RecordKindName>

/** Each time that it reads again, somebody else wrote. So many at once are more than the roles of a project. */
const most = 30

/**
 * Reads, decides and writes, all of it on one commit: when a record of the family was written in between, or one of `more`, it
 * does the three again. A refusal is held to the same, because what was read in two commits may fail a rule that neither fails.
 * `make` gives undefined when what it would write is there already, as after a cut.
 */
export const writeHeld = Effect.fnUntraced(function*<E, R>(make: Effect.Effect<Write | undefined, E, R>, more: ReadonlyArray<RecordKindName> = []) {
  const records = yield* Records
  for (let left = most;; left -= 1) {
    const commit = yield* records.commit
    const done = yield* Effect.result(Effect.gen(function*() {
      const one = yield* make
      if (one !== undefined) yield* records.write({ ...one, read: { commit, kinds: [...family, ...more] } })
    }))
    if (Result.isSuccess(done)) return
    if (left === 0 || commit === (yield* records.commit)) return yield* Effect.fail<E | RecordsError>(done.failure)
  }
})
