import { stage } from "../services/stages.ts"
import { latest, levelChecks, openingCheck, verdictOf } from "./facts/last.ts"

export default stage({
  name: "checking",
  holds: (facts) => openingCheck(facts) !== "passed" || (verdictOf(facts)?.state === "passed" && levelChecks(facts) !== "passed"),
  since: (facts) => latest(facts.last?.at, verdictOf(facts)?.at) ?? facts.change.opened_at
})
