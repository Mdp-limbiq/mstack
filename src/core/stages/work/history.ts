import { Effect } from "effect"
import { Slug } from "../../schema/ids.ts"
import type { ChangeName } from "../../schema/ids.ts"
import type { ReviewText } from "../../schema/records/review.ts"
import type { ReviewRow, SubmissionRow } from "../../schema/tables/index.ts"
import type { Section } from "../../schema/body.ts"
import { Store } from "../../services/store.ts"
import { isVerdict } from "../facts/last.ts"
import { reportOf, verdictText } from "../say/kept.ts"

// `## Reports` and `## Reviews` of the record of a change, for whoever closes it: `abandon`, and `merge`.

/** As a quote: a heading or a block of code of a role would break the page. */
const quote = (text: string) => text.trim().split("\n").map((line) => `> ${line}`.trimEnd()).join("\n")
const part = (name: string, text: string | undefined) => (text === undefined || text.trim() === "" ? [] : [`**${name}**\n\n${quote(text)}`])

const reportText = ({ at, commit, number }: SubmissionRow, report: string) => [`### ${number}, ${at}, commit \`${commit}\``, quote(report)].join("\n\n")

const reviewText = ({ at, round, scope, state, submission }: ReviewRow, { answers, backlog, findings }: ReviewText) =>
  [
    `### Round ${round}, ${at}: ${state === "passed" ? "pass" : "fail"}`,
    `Of the submission ${submission}. It read: ${scope}.`,
    ...answers.flatMap(({ base, branch, ran, row }) =>
      part(`${row}`, [ran, ...(base === undefined ? [] : [`base: ${base}`]), ...(branch === undefined ? [] : [`branch: ${branch}`])].join("\n"))),
    ...findings.flatMap(({ blocks, id, text }) => part(blocks === undefined ? id : `${id}, ${blocks}`, text)),
    ...backlog.flatMap(({ text, title }) => part("Proposed", `${title}\n${text}`))
  ].join("\n\n")

const page = (parts: ReadonlyArray<string>) => (parts.length === 0 ? "" : `\n${parts.join("\n\n")}\n`)

export const historyOf = Effect.fnUntraced(function*(name: ChangeName): Effect.fn.Return<ReadonlyArray<Section>, Effect.Error<ReturnType<typeof reportOf>>, Store> {
  const store = yield* Store
  const submissions = yield* store.rows("submission", { change: name }, { order: ["number"] })
  const reviews = yield* store.rows("review", { subject_kind: "change", subject: Slug.make(name) }, { order: ["submission", "at"] })
  const reports = yield* Effect.forEach(submissions, (one) => Effect.map(reportOf(one), (report) => reportText(one, report)))
  const verdicts = yield* Effect.forEach(reviews.filter(isVerdict), (one) => Effect.map(verdictText(one), (text) => reviewText(one, text)))
  return [{ heading: "Reports", text: page(reports) }, { heading: "Reviews", text: page(verdicts) }]
})
