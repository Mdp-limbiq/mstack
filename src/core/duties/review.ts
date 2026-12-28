import { Effect } from "effect"
import { printAddress } from "../schema/address.ts"
import { duty } from "../services/duties.ts"
import { Stages } from "../services/stages.ts"
import { roundsSaid } from "../stages/facts/directed.ts"
import { reviewOwed } from "../stages/facts/round.ts"

export default duty({
  kind: "review",
  owes: Effect.gen(function*() {
    const open = yield* (yield* Stages).open
    return open.flatMap((now) => {
      const { facts: { change }, owes, since } = now
      const facts = reviewOwed(now)
      return facts === undefined ? [] : [{ address: owes ?? printAddress({ role: "reviewer", change: change.name }), subject: change.name, since, facts, also: roundsSaid(now.facts, "reviewer") }]
    })
  }),
  says: ({ also, facts: { submission }, subject }) => `the review of the submission ${submission} of ${subject}${also === undefined ? "" : ` (${also})`}: read it, run it and give your verdict with \`review\``
})
