import { Effect } from "effect"
import { runbooksNow } from "../operators/runbooks.ts"
import { openRuns, saysRun } from "../operators/runs.ts"
import { duty } from "../services/duties.ts"
import { Store } from "../services/store.ts"

export default duty({
  kind: "operate",
  owes: Effect.gen(function*() {
    const runs = yield* openRuns(yield* Store)
    if (runs.length === 0) return []
    const runbooks = new Map((yield* runbooksNow).map((one) => [one.name, one]))
    // Of a runbook that nobody has any more, nobody owes anything
    return runs.flatMap(({ at, due_at, runbook }) => {
      const its = runbooks.get(runbook)
      return its === undefined ? [] : [{ address: its.address, subject: runbook, since: at, facts: { runbook, due_at } }]
    })
  }),
  says: ({ facts }) => saysRun(facts)
})
