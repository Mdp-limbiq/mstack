import { Effect, Stream } from "effect"
import { fiber } from "../../../core/services/fiber.ts"
import { Jobs } from "../../../core/services/host.ts"
import { Stages } from "../../../core/services/stages.ts"
import type { ChangeFacts } from "../../../core/services/stages.ts"
import { settings } from "../../../core/settings.ts"
import { needsFull } from "../../../core/stages/facts/last.ts"
import { Store } from "../../../core/services/store.ts"
import { Checks } from "../../../core/services/tree.ts"
import type { Host } from "../host.ts"
import { restIfItFails, startOrLater } from "../rest.ts"

/** The quick ones open the review, and the full ones run beside it. */
const missing = (facts: ChangeFacts) => {
  const { full, hasQuick, last, quick } = facts
  if (last === undefined) return undefined
  if (hasQuick && quick !== "passed") return quick === "none" ? "quick" as const : undefined
  return full === "none" && last.conflict === null && needsFull(facts) ? "full" as const : undefined
}

export const startMissing = Effect.gen(function*() {
  const jobs = yield* Jobs
  const checks = yield* Checks
  for (const { facts } of yield* (yield* Stages).open) {
    const suite = missing(facts)
    if (suite === undefined || facts.last === undefined) continue
    const { commit } = facts.last
    yield* startOrLater(jobs, `check ${suite} ${commit}`, restIfItFails(Effect.asVoid(checks.run({ commit, suite, asked_by: "supervisor" })), (yield* settings).duties))
  }
})

export default fiber<Host>({
  name: "checks",
  holds: "the checks of what was submitted",
  run: Effect.gen(function*() {
    const store = yield* Store
    yield* Stream.runForEach(store.changes, () => startMissing)
  })
})
