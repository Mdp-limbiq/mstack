import { dutyId, dutyRevision } from "../../schema/duties.ts"
import type { Commit } from "../../schema/ids.ts"
import type { ReviewScope } from "../../schema/records/review.ts"
import type { ReviewRow } from "../../schema/tables/index.ts"
import type { ChangeFacts, ChangeNow } from "../../services/stages.ts"
import { directionTo, isVerdict } from "./last.ts"

export const failedReviews = ({ reviews }: Pick<ChangeFacts, "reviews">): ReadonlyArray<ReviewRow> => reviews.filter(({ state }) => state === "failed")

/** The facts of the duty `review`. Undefined while there is none to give. */
export const reviewOwed = ({ facts, round, stage }: Pick<ChangeNow, "facts" | "round" | "stage">) =>
  stage !== "reviewing" || facts.last === undefined
    ? undefined
    : { submission: facts.last.number, round, directed_at: directionTo(facts, "reviewer")?.at ?? null }

export const reviewDuty = (now: ChangeNow) => {
  const owed = reviewOwed(now)
  return owed === undefined || now.owes === null ? undefined : {
    duty: dutyId({ kind: "review", subject: now.facts.change.name, address: now.owes }),
    revision: dutyRevision("review", owed)
  }
}

export interface NextReview {
  readonly round: number
  readonly scope: ReviewScope
  readonly passed: Commit | undefined
}

/** What the next review reads: the last verdict says it, whichever submission it was of. */
export const nextReview = (facts: Pick<ChangeFacts, "reviews" | "submissions" | "reviewResolution">): NextReview => {
  if (facts.reviewResolution !== undefined) return { round: facts.reviewResolution.round, scope: "repair", passed: undefined }
  const round = failedReviews(facts).length + 1
  const verdict = facts.reviews.filter(isVerdict).at(-1)
  if (verdict === undefined) return { round, scope: "full", passed: undefined }
  const read = facts.submissions.find(({ number }) => number === verdict.submission)
  return verdict.state === "passed" && read !== undefined
    ? { round, scope: "difference", passed: read.commit }
    : { round, scope: "repair", passed: undefined }
}
