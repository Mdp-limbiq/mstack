import { Effect } from "effect"
import type { Address } from "../../schema/address.ts"
import type { DutyFacts } from "../../schema/duties.ts"
import { Unavailable } from "../../schema/errors.ts"
import type { DirectionRow, SubmissionRow } from "../../schema/tables/index.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import type { NewMessageOf } from "../../services/store.ts"
import { fullFailed, verdictOf } from "../facts/last.ts"
import { nextReview } from "../facts/round.ts"
import { rulingSubject } from "../facts/resolution.ts"
import { endsIt } from "../facts/directed.ts"
import { failedRun } from "./checks.ts"
import { fit } from "./fit.ts"
import { placeOf, readText, reportOf, verdictText } from "./kept.ts"
import { copyTo, reviewerOf } from "./who.ts"

const missing = (what: string) => new Unavailable({ needs: what, says: "it is not there" })

export const requestOf = (
  facts: ChangeFacts,
  { last, report, round, ...rest }: { readonly last: Pick<SubmissionRow, "commit">; readonly report: string; readonly round: number; readonly cto: Address; readonly directed?: string }
): NewMessageOf<"review.requested"> => {
  const { change: { name: change, writer } } = facts
  const directed = rest.directed === undefined ? {} : { directed: rest.directed }
  return {
    kind: "review.requested",
    from: writer,
    to: reviewerOf(facts),
    ...copyTo(rest.cto, writer),
    subject: change,
    change,
    body: { commit: last.commit, round, report, ...directed }
  }
}

export const reviewRequested = Effect.fnUntraced(function*(facts: ChangeFacts, cto: Address, again: DirectionRow | undefined) {
  const { last } = facts
  if (last === undefined) return yield* missing("the submission")
  const report = yield* reportOf(last)
  const { round } = nextReview(facts)
  const ruling = facts.reviewResolution?.state === "confirming" ? facts.reviewResolution.ruling : undefined
  const said = ruling !== undefined ? { directed: `Independently confirm the ruled findings and only what changed from ${ruling.failed.commit} to ${last.commit}. Your verdict is required.\n\n${ruling.text}` }
    : again === undefined ? {} : { directed: yield* readText({ path: again.text_path, sha256: again.text_sha256 }) }
  const direction = ruling?.direction ?? again
  const all = [placeOf(last.report_path), ...(direction === undefined ? [] : [placeOf(direction.text_path)])].join(" and ")
  return fit(requestOf(facts, { last, report, round, cto, ...said }), { all })
})

export const stoppedReviewOf = ({ last, reviewResolution }: ChangeFacts): DutyFacts<"resolve-review"> | undefined =>
  last !== undefined && reviewResolution?.state === "held" ? { submission: last.number, held_at: reviewResolution.at } : undefined

export const reviewStopped = Effect.fnUntraced(function*(facts: ChangeFacts, cto: Address) {
  const { change: { name }, last, reviewResolution } = facts
  const verdict = verdictOf(facts)
  const found = verdict?.state === "failed" ? yield* verdictText(verdict).pipe(Effect.orElseSucceed(() => undefined)) : undefined
  const ruling = reviewResolution?.state === "held" && reviewResolution.canRule && last !== undefined && verdict !== undefined && found !== undefined
    ? `For one correction, start the text of \`direct ${name}\` with \`${rulingSubject(name, last, verdict)}\`, then one \`finding-id: direction\` line per finding. Independent confirmation on the corrected commit is required.\n\n`
    : "A correction cannot be released here. "
  const findings = found?.findings.map(({ id, text }) => `- ${id}: ${text}`).join("\n") ?? ""
  const text = `The review of ${name} stopped for the CTO. ${ruling}You can also ${endsIt(name)}.\n\n${findings}`
  return fit({ kind: "duty", from: "supervisor", to: cto, subject: name, change: name, body: { text } }, { all: placeOf(verdict?.text_path ?? null) })
})

export const reviewFailed = Effect.fnUntraced(function*(facts: ChangeFacts, cto: Address) {
  const { change: { name: change, writer } } = facts
  const verdict = verdictOf(facts)
  if (verdict === undefined) return yield* missing("the verdict")
  const { findings: [first, ...rest] } = yield* verdictText(verdict)
  if (first === undefined) return yield* missing("a finding of the review that failed")
  const checks = fullFailed(facts) ? yield* failedRun(facts, "full") : null
  const message: NewMessageOf<"review.failed"> = {
    kind: "review.failed",
    from: reviewerOf(facts),
    to: writer,
    ...copyTo(cto, writer),
    subject: change,
    change,
    body: { findings: [first, ...rest], checks }
  }
  return fit(message, { all: placeOf(verdict.text_path) })
})
