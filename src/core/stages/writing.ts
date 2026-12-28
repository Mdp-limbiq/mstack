import { Effect } from "effect"
import { dutyId, dutyMessageId, dutyRevision } from "../schema/duties.ts"
import { stage } from "../services/stages.ts"
import { directionTo, endOf, fullFailed, gaveBack, isBeingRead, latest, verdictOf } from "./facts/last.ts"
import type { ChangeFacts } from "../services/stages.ts"
import { checksNews, conflictNews, quickNews } from "./say/checks.ts"
import { directed } from "./say/directed.ts"
import { givenBack } from "./say/queue.ts"
import { reviewFailed, reviewStopped, stoppedReviewOf } from "./say/review.ts"
import { ctoOf, isNewSubmission, isNewVerdict } from "./say/who.ts"

const failsAlone = (facts: ChangeFacts) => (fullFailed(facts) || (facts.last?.conflict ?? null) !== null) &&
  (facts.reviewResolution?.state === "confirming" || !isBeingRead(facts))

const since = (facts: ChangeFacts) => {
  const { change, last } = facts
  if (facts.reviewResolution?.state === "held") return facts.reviewResolution.at
  const direction = directionTo(facts, "writer")
  if (direction !== undefined) return direction.at
  if (last === undefined) return change.opened_at
  const verdict = verdictOf(facts)
  // A batch has no hour of its end in the facts, so it counts from the approval
  if (gaveBack(facts) !== undefined) return latest(facts.approvals.at(-1)?.at, last.at)!
  if (verdict?.state === "failed") return verdict.at
  return latest(last.at, verdict?.at, facts.quick === "failed" ? endOf(facts, "quick") : endOf(facts, "full"))!
}

export default stage({
  name: "writing",
  holds: (facts) =>
    facts.reviewResolution?.state === "held" || facts.last === undefined || facts.quick === "failed" || verdictOf(facts)?.state === "failed" || failsAlone(facts) ||
    directionTo(facts, "writer") !== undefined || gaveBack(facts) !== undefined,
  since,
  announces: Effect.fnUntraced(function*(now, before) {
    const { writer } = now.change
    const stopped = stoppedReviewOf(now)
    if (stopped !== undefined) {
      const was = stoppedReviewOf(before.facts)
      if (was?.submission === stopped.submission && was.held_at === stopped.held_at) return []
      const address = yield* ctoOf(now.change)
      const kind = "resolve-review"
      const id = dutyMessageId({ duty: dutyId({ kind, subject: now.change.name, address }), revision: dutyRevision(kind, stopped), given: 0, attempt: 0 })
      return [{ ...yield* reviewStopped(now, address), id }]
    }
    const direction = directionTo(now, "writer")
    if (direction !== undefined && direction.at !== directionTo(before.facts, "writer")?.at) {
      return direction.by === writer ? [] : [yield* directed(now, direction)]
    }
    if (gaveBack(now)?.batch !== gaveBack(before.facts)?.batch) return [yield* givenBack(now)]
    if (isNewVerdict(now, before.facts) && verdictOf(now)?.state === "failed") {
      const cto = yield* ctoOf(now.change)
      return [yield* reviewFailed(now, cto), ...(yield* conflictNews(now, before, { to: writer, entered: true }))]
    }
    const entered = before.stage !== "writing" || isNewSubmission(now, before.facts)
    return [
      ...(yield* quickNews(now, before)),
      ...(yield* checksNews(now, before, { to: writer, entered })),
      ...(yield* conflictNews(now, before, { to: writer, entered }))
    ]
  })
})
