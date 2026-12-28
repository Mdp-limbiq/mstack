import { Effect } from "effect"
import { askedMessage, factsOf, researcherOf } from "../questions/messages.ts"
import { duty } from "../services/duties.ts"
import { Records } from "../services/records.ts"
import type { DatedId } from "../schema/ids.ts"
import { sinceSaid } from "./read/since.ts"

export default duty({
  kind: "research",
  owes: Effect.gen(function*() {
    const asked = (yield* (yield* Records).list("research")).filter(({ value }) => value.header.state === "asked")
    return yield* Effect.forEach(asked, (one) =>
      Effect.map(sinceSaid(["research.asked"], one.id), (since) => ({ address: researcherOf(one.id), subject: one.id, since, facts: factsOf(one) })))
  }),
  says: ({ subject }) => `the answer to the question ${subject}: give it with \`research_answer\``,
  message: ({ subject }) => Effect.map(Effect.flatMap(Records, (records) => records.get("research", subject as DatedId)), askedMessage)
})
