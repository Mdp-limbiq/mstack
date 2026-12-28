import { stage } from "../services/stages.ts"
import { latest, levelChecks, needsFull, verdictOf } from "./facts/last.ts"

/** The old name still reads. Only the supervisor has work between the last pass and the queue row. */
export default stage({
  name: "approving",
  holds: (facts) => verdictOf(facts)?.state === "passed" && levelChecks(facts) === "passed",
  since: (facts) => latest(verdictOf(facts)?.at, ...facts.attempts
    .filter(({ state, suite }) => state === "passed" && (suite === "quick" || needsFull(facts)))
    .map(({ ended_at }) => ended_at)) ?? facts.change.opened_at
})
