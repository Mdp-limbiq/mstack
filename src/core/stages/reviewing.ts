import { Effect } from "effect"
import { stage } from "../services/stages.ts"
import { directionTo, endOf, latest, openingCheck, verdictOf } from "./facts/last.ts"
import { openingPassed } from "./say/checks.ts"
import { reviewRequested } from "./say/review.ts"
import { ctoOf, isNewSubmission } from "./say/who.ts"

export default stage({
  name: "reviewing",
  holds: (facts) => openingCheck(facts) === "passed" && verdictOf(facts) === undefined,
  since: (facts) => latest(facts.last?.at, endOf(facts, facts.hasQuick ? "quick" : "full"), directionTo(facts, "reviewer")?.at) ?? facts.change.opened_at,
  announces: Effect.fnUntraced(function*(now, before) {
    const again = directionTo(now, "reviewer")
    const isAgain = again !== undefined && again.at !== directionTo(before.facts, "reviewer")?.at
    if (before.stage === "reviewing" && !isAgain && !isNewSubmission(now, before.facts)) return []
    const requested = yield* reviewRequested(now, yield* ctoOf(now.change), isAgain ? again : undefined)
    return [requested, ...(isAgain ? [] : yield* openingPassed(now, before))]
  })
})
