import { Effect } from "effect"
import { Refused } from "../../schema/errors.ts"
import { Records } from "../../services/records.ts"
import type { RecordsError, WriteOrder } from "../../services/records.ts"

const isOtherRev = (error: unknown) => error instanceof Refused && error.rule === "other-rev"

/**
 * Reads the records, changes them and writes them. When somebody wrote one of them in between, it reads them again.
 * `make` gives undefined when what it would write is there already, as after a cut.
 */
export const writeFresh = <E, R>(make: Effect.Effect<WriteOrder | undefined, E, R>) =>
  Effect.gen(function*() {
    const records = yield* Records
    const one = yield* make
    if (one !== undefined) yield* Effect.asVoid(records.write(one)).pipe(Effect.mapError((error) => ({ error })))
  }).pipe(
    Effect.retry({ times: 5, while: (failure) => isWrite(failure) && isOtherRev(failure.error) }),
    Effect.mapError((failure) => (isWrite(failure) ? failure.error : failure as E))
  )

const isWrite = (failure: unknown): failure is { readonly error: RecordsError } =>
  typeof failure === "object" && failure !== null && "error" in failure && !("_tag" in failure)
