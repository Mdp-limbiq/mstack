import { sentBack } from "../../schema/duties.ts"
import type { SentBack } from "../../schema/duties.ts"
import type { Time } from "../../schema/ids.ts"
import type { ReviewRow } from "../../schema/tables/index.ts"
import type { ChangeFacts, ChecksNow } from "../../services/stages.ts"

// What the facts of a change say about its last submission. Nothing here reads anything.

/** The checks that the level asks for are the full ones, except in an experiment, that has the quick ones. */
export const needsFull = ({ hasQuick, level }: ChangeFacts): boolean => level !== "experiment" || !hasQuick

export const openingCheck = ({ full, hasQuick, quick }: ChangeFacts): ChecksNow => (hasQuick ? quick : full)
export const levelChecks = (facts: ChangeFacts): ChecksNow => (needsFull(facts) ? facts.full : facts.quick)
export const fullFailed = (facts: ChangeFacts): boolean => needsFull(facts) && facts.full === "failed"

export const isVerdict = ({ state }: ReviewRow): boolean => state === "passed" || state === "failed"

const ofLast = <A extends { readonly submission: number | null }>(all: ReadonlyArray<A>, { last }: ChangeFacts): ReadonlyArray<A> =>
  all.filter(({ submission }) => submission === (last?.number ?? null))

export const verdictOf = (facts: ChangeFacts): ReviewRow | undefined =>
  facts.last === undefined ? undefined : ofLast(facts.reviews, facts).filter(isVerdict).at(-1)
export const isBeingRead = (facts: ChangeFacts): boolean =>
  facts.last !== undefined && ofLast(facts.reviews, facts).some(({ state }) => state === "running")

export const directionTo = (facts: ChangeFacts, to: "writer" | "reviewer") =>
  ofLast(facts.directions, facts).filter((one) => one.to === to).at(-1)

/** The batch that gave the last submission back. One that was put back waits for the next batch and is still approved. */
export const gaveBack = (facts: ChangeFacts) =>
  facts.last === undefined
    ? undefined
    : ofLast(facts.batches, facts).filter(({ result }) => result === "conflict" || result === "failed").at(-1)

export const approvalOf = ({ approvals, last }: ChangeFacts) =>
  last === undefined ? undefined : approvals.filter(({ commit }) => commit === last.commit).at(-1)

export const latest = (...times: ReadonlyArray<Time | null | undefined>): Time | undefined =>
  times.filter((time) => time != null).sort().at(-1)

export const attemptsOf = ({ attempts }: ChangeFacts, suite: "quick" | "full") => attempts.filter((one) => one.suite === suite)
export const endOf = (facts: ChangeFacts, suite: "quick" | "full"): Time | null | undefined => attemptsOf(facts, suite).at(-1)?.ended_at

/**
 * What sent a change back to its writer, with the id of that one time: the fact of the duty `write`. Undefined when it is
 * new. The last thing that happened is the one that counts.
 */
export const sentBackOf = (facts: ChangeFacts): SentBack | undefined => {
  const { last } = facts
  const quickKey = facts.quick === "failed" ? last?.quick_key ?? null : null
  const quickFailure = quickKey === null ? undefined : sentBack({ by: "checks.failed", tree_key: quickKey })
  // Giving a ruled quick-check repair back to its writer does not change what failed.
  if (quickFailure !== undefined && facts.reviewResolution?.state === "confirming") return quickFailure
  const direction = directionTo(facts, "writer")
  if (direction !== undefined) return sentBack({ by: "change.directed", at: direction.at })
  if (last === undefined) return undefined
  const back = gaveBack(facts)
  if (back !== undefined) return sentBack({ by: back.result === "conflict" ? "merge.conflict" : "merge.failed", batch: back.batch })
  const verdict = verdictOf(facts)
  if (verdict?.state === "failed") return sentBack({ by: "review.failed", review: verdict.id })
  if (last.conflict !== null) return sentBack({ by: "merge.conflict", base: last.conflict.base })
  if (fullFailed(facts) && last.full_key !== null) return sentBack({ by: "checks.failed", tree_key: last.full_key })
  return quickFailure
}
