import { Effect } from "effect"
import { duty } from "../services/duties.ts"
import type { DutyFacts } from "../schema/duties.ts"
import { Stages } from "../services/stages.ts"
import type { ChangeNow } from "../services/stages.ts"
import { fullChecks } from "./read/full-checks.ts"
import { emptyCommit, roundsSaid } from "../stages/facts/directed.ts"
import { sentBackOf } from "../stages/facts/last.ts"

const why = {
  "checks.failed": "its checks failed",
  "review.failed": "its review failed",
  "change.directed": "it was sent back with directions",
  "merge.conflict": "it does not merge with the base",
  "merge.failed": "its checks failed when it was merged with the base"
} as const

export const writeOwed = ({ stage, facts }: ChangeNow): DutyFacts<"write"> | undefined =>
  stage === "writing" && facts.reviewResolution?.state !== "held"
    ? { submission: facts.last?.number ?? null, sent_back: sentBackOf(facts) ?? null, full_checks: fullChecks(facts) }
    : undefined

export default duty({
  kind: "write",
  owes: Effect.gen(function*() {
    const open = yield* (yield* Stages).open
    return open.flatMap((now) => {
      const owed = writeOwed(now)
      const { facts, since } = now
      return owed === undefined ? [] : [{
        address: facts.change.writer,
        subject: facts.change.name,
        since,
        facts: owed,
        also: roundsSaid(facts, "writer")
      }]
    })
  }),
  says: ({ also, facts: { sent_back }, subject }) => {
    if (sent_back === null) return `the change ${subject}: write it, commit it and hand it over with \`submit\``
    const rounds = also === undefined ? "" : ` (${also})`
    const nothing = sent_back.by === "change.directed" ? `. If nothing is missing, hand over ${emptyCommit}, or tell your CTO with \`send\`` : ""
    return `the repair of ${subject}, because ${why[sent_back.by]}${rounds}: commit it and hand it over with \`submit\`${nothing}`
  }
})
