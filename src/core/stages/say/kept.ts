import { Effect, Result } from "effect"
import { decodeWith, parseYaml } from "../../schema/codec.ts"
import { Unavailable } from "../../schema/errors.ts"
import { ReviewText } from "../../schema/records/review.ts"
import type { ReviewRow, SubmissionRow } from "../../schema/tables/index.ts"
import { Store } from "../../services/store.ts"
import type { KeptText } from "../../services/store.ts"

// The report of a writer and the verdict of a reviewer, as `submit` and `review` kept them. The second one is YAML.

export const readText = Effect.fnUntraced(function*(kept: KeptText) {
  const store = yield* Store
  return yield* store.readText(kept).pipe(
    Effect.catchTag("FileFailed", ({ path, why }) => Effect.fail(new Unavailable({ needs: path, says: why })))
  )
})

/** Where it is, for a role that reads it from the folder of the project. */
export const placeOf = (path: string | null) => path === null ? "it was not kept" : `the file .mstack/state/${path} of the project`

const readVerdict = Effect.fnUntraced(function*(kept: KeptText) {
  const text = yield* readText(kept)
  return yield* Effect.fromResult(Result.flatMap(parseYaml(text), decodeWith(ReviewText, "kept-text"))).pipe(
    Effect.mapError(({ says }) => new Unavailable({ needs: kept.path, says }))
  )
})

export const reportOf = ({ report_path, report_sha256 }: SubmissionRow) => readText({ path: report_path, sha256: report_sha256 })

export const verdictText = ({ id, text_path, text_sha256 }: ReviewRow) =>
  text_path === null || text_sha256 === null
    ? Effect.fail(new Unavailable({ needs: `the text of the review ${id}`, says: "it was not kept" }))
    : readVerdict({ path: text_path, sha256: text_sha256 })
