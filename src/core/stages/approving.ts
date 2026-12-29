import { Effect } from "effect"
import { stage } from "../services/stages.ts"
import { latest, levelChecks, needsFull, verdictOf } from "./facts/last.ts"
import { fit } from "./say/fit.ts"
import { architectureNoticeId } from "./say/queue.ts"
import { ctoOf } from "./say/who.ts"

/** A change that passed can still need its CTO before the supervisor queues it. */
export default stage({
  name: "approving",
  holds: (facts) => verdictOf(facts)?.state === "passed" && levelChecks(facts) === "passed",
  since: (facts) => latest(verdictOf(facts)?.at, ...facts.attempts
    .filter(({ state, suite }) => state === "passed" && (suite === "quick" || needsFull(facts)))
    .map(({ ended_at }) => ended_at)) ?? facts.change.opened_at,
  announces: Effect.fnUntraced(function*(now) {
    if (!now.architectureDue?.length) return []
    const { name: change, item } = now.change
    const paths = now.architectureDue.join(", ").replaceAll(/[\r\n]/g, " ")
    const why = item === null
      ? "it has no item an architecture can name. Take the files out of the change."
      : `no architecture of ${item} is decided. Ask for one with \`architecture_ask\`, or take the files out of the change.`
    return [fit({
      id: architectureNoticeId(now), kind: "happened", from: "supervisor", to: yield* ctoOf(now.change), subject: change, change,
      body: {
        what: "change.architecture-due", about: `change/${change}`, facts: { commit: now.last!.commit, item },
        line: `${change} passed its review and its checks and waits: it touches ${paths}, where an error costs money, access or data, and ${why}`
      }
    }, { all: "see the danger paths in mstack.yaml" })]
  })
})
