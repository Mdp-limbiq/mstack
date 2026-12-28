import { Effect } from "effect"
import { Unavailable } from "../schema/errors.ts"
import { ChangeName } from "../schema/ids.ts"
import { duty } from "../services/duties.ts"
import { Stages } from "../services/stages.ts"
import { reviewStopped, stoppedReviewOf } from "../stages/say/review.ts"

export default duty({
  kind: "resolve-review",
  owes: Effect.gen(function*() {
    const stages = yield* Stages
    const stopped = (yield* stages.open).flatMap(({ facts }) => {
      const held = stoppedReviewOf(facts)
      return held === undefined ? [] : [{ change: facts.change, held }]
    })
    return yield* Effect.forEach(stopped, ({ change, held }) =>
      Effect.map(stages.ctoOf(change), (address) => ({ address, subject: change.name, since: held.held_at, facts: held })))
  }),
  says: ({ subject }) => `resolution of the stopped review of ${subject}: give the exact ruling in the review handoff if it is available, or end the change`,
  message: Effect.fnUntraced(function*({ address, subject, facts: owed }) {
    const stages = yield* Stages
    const { facts } = yield* stages.of(ChangeName.make(subject))
    const held = stoppedReviewOf(facts)
    if (held?.submission !== owed.submission || held.held_at !== owed.held_at || (yield* stages.ctoOf(facts.change)) !== address) {
      return yield* new Unavailable({ needs: `the stopped review of ${subject}`, says: "it changed" })
    }
    return yield* reviewStopped(facts, address)
  })
})
