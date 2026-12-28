import { Effect } from "effect"
import type { Address } from "../../schema/address.ts"
import type { ChangeName } from "../../schema/ids.ts"
import { rulesOn } from "../../schema/records/review.ts"
import type { ReviewRow, SubmissionRow } from "../../schema/tables/index.ts"
import type { ChangeFacts, ReviewResolution } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { verdictText } from "../say/kept.ts"
import { verdictOf } from "./last.ts"
import { failedReviews } from "./round.ts"

const prefix = "change-correction/"
export const rulingSubject = (change: ChangeName, { commit, number }: SubmissionRow, { id }: ReviewRow) => `${prefix}${change}/${number}/${commit}/${id}`

export const rulingIds = Effect.fnUntraced(function*(change: ChangeName, failed: SubmissionRow, verdict: ReviewRow, text: string) {
  const [subject, ...decision] = text.trim().split(/\r?\n/)
  if (subject !== rulingSubject(change, failed, verdict)) return undefined
  const findings = (yield* verdictText(verdict)).findings.map(({ id }) => id)
  return rulesOn(decision.join("\n"), findings) ? findings : undefined
})

export const resolutionOf = Effect.fnUntraced(function*(facts: ChangeFacts, cto: Address, limit: number) {
  const { change, directions, last, submissions } = facts
  if (last === undefined) return undefined
  const failed = failedReviews(facts)
  const verdict = verdictOf(facts)
  const held = (at: ReviewRow["at"], canRule = false) => ({ state: "held", at, canRule, round: limit }) satisfies ReviewResolution
  const store = yield* Store
  for (const direction of directions.filter(({ one_more, to }) => one_more && to === "writer")) {
    const text = yield* store.readText({ path: direction.text_path, sha256: direction.text_sha256 }).pipe(Effect.orElseSucceed(() => undefined))
    if (text === undefined) return held(direction.at)
    if (!text.trimStart().startsWith(prefix)) continue
    const before = submissions.find(({ number }) => number === direction.submission)
    const dispute = before === undefined ? undefined : failed.findLast(({ submission }) => submission === before.number)
    if (before === undefined || dispute === undefined || dispute.at >= direction.at) return held(direction.at)
    // The general CTO used to rule on changes of the only product line.
    if (direction.by !== cto && direction.by !== "general-cto") return held(direction.at)
    const findingIds = yield* rulingIds(change.name, before, dispute, text).pipe(Effect.orElseSucceed(() => undefined))
    if (findingIds === undefined) return held(direction.at)
    const ruling = { direction, failed: before, text, findingIds }
    const round = dispute.round
    if (last.number === before.number) return { state: "ruled", ruling, round } satisfies ReviewResolution
    const corrections = submissions.filter(({ number }) => number > before.number)
    if (corrections.some(({ number, at }, index) => number !== before.number + index + 1 || at < direction.at)) return held(last.at)
    const refused = failed.find(({ submission }) => submission !== null && submission > before.number)
    if (refused !== undefined) return held(refused.at)
    return { state: "confirming", ruling, round } satisfies ReviewResolution
  }
  return verdict?.state === "failed" && failed.length >= limit ? held(verdict.at, true) : undefined
})
