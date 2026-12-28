import { Effect } from "effect"
import { answersFor, eventMessage, owedFacts, readEvent } from "../infrastructure/events.ts"
import { openEvents } from "../infrastructure/state.ts"
import { Unavailable } from "../schema/errors.ts"
import { duty } from "../services/duties.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { sinceSaid } from "./read/since.ts"

export default duty({
  kind: "infrastructure",
  owes: Effect.gen(function*() {
    const records = yield* Records
    const events = (yield* openEvents).map(({ at, event }) => ({ address: answersFor, subject: event.subject, since: at, facts: owedFacts(event) }))
    // What it has to know between two wakes is there from the first one
    const first = (yield* records.find("infrastructure-state")) === undefined
      ? [{ address: answersFor, subject: "infrastructure", since: yield* sinceSaid(["duty"], "infrastructure"), facts: { event: null, kind: null, full: false, rev: null } }]
      : []
    return [...events, ...first]
  }),
  says: ({ facts: { event, full, kind }, subject }) =>
    event !== null && kind !== null
      ? `an answer to \`${kind}\` of ${subject}${kind === "trigger.near" ? `, that is ${full ? "full" : "near"}` : ""}, the event ${event}`
      : "the first `infrastructure/state.md`",
  message: Effect.fnUntraced(function*({ address, facts: { event }, subject }) {
    if (event !== null) {
      const row = yield* (yield* Store).row("infra_event", { id: event })
      if (row === undefined) return yield* new Unavailable({ needs: `the event ${event}`, says: "the store does not have it" })
      return eventMessage(yield* readEvent(row))
    }
    return { kind: "duty", from: "supervisor", to: address, subject, body: { text: "This project has no `infrastructure/state.md` yet." } }
  })
})
