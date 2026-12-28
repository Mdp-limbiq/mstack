import { Schema, SchemaGetter } from "effect"
import { Slug, Text } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"

// What a reviewer says: the input of `review`. It is kept under `## Reviews` of the change.

export const Blocks = Schema.Literals(["normal-use", "data-loss", "security", "broken-rule", "missing-scope"])
export type Blocks = typeof Blocks.Type

export const Verdict = Schema.Literals(["pass", "fail"])
export type Verdict = typeof Verdict.Type

export const ReviewScope = Schema.Literals(["full", "repair", "difference"])
export type ReviewScope = typeof ReviewScope.Type

export const reviewLimit = 2

export const rulesOn = (decision: string, ids: ReadonlyArray<string>): boolean => {
  const lines = decision.trim().split(/\r?\n/)
  return ids.length > 0 && lines.length === ids.length && ids.every((id) =>
    lines.filter((line) => line.startsWith(`${id}:`) && line.slice(id.length + 1).trim() !== "").length === 1
  )
}

export const ReviewAnswer = Schema.Struct({
  /** The question or finding being answered. */
  row: Slug,
  ran: Schema.String,
  /** What each side showed. */
  base: Schema.optionalKey(Schema.String),
  branch: Schema.optionalKey(Schema.String)
})
export type ReviewAnswer = typeof ReviewAnswer.Type

export const Finding = Schema.Struct({
  id: Slug,
  text: Text,
  blocks: Schema.optionalKey(Blocks)
})
export type Finding = typeof Finding.Type

/** As it is kept and sent. One of before 2026-12-24 has its text in four parts. */
export const KeptFinding = Schema.Union([
  Finding,
  Schema.Struct({ id: Slug, blocks: Blocks, where: Text, ran: Schema.String, saw: Schema.String, expected: Schema.String }).pipe(
    Schema.decodeTo(Schema.toType(Finding), {
      decode: SchemaGetter.transform(({ blocks, expected, id, ran, saw, where }) => ({ id, blocks, text: `${where}. Ran: ${ran}. Saw: ${saw}. Expected: ${expected}` })),
      encode: SchemaGetter.forbidden(() => "a finding is written as one text")
    })
  )
])

/** What does not block: it becomes an item in the state `proposed`. */
export const Proposal = Schema.Struct({ title: Text, text: Schema.String })
export type Proposal = typeof Proposal.Type

export const ReviewText = Schema.Struct({
  answers: Schema.Array(ReviewAnswer),
  findings: Schema.Array(KeptFinding),
  backlog: Schema.Array(Proposal)
})
export type ReviewText = typeof ReviewText.Type

export interface ReviewOf {
  readonly verdict: Verdict
  readonly text: ReviewText
  /** The questions that it has to answer. */
  readonly rows: ReadonlyArray<string>
}

const empty = (text: string) => text.trim() === ""

export const reviewRules: ReadonlyArray<Rule<ReviewOf>> = [
  {
    id: "review-answers",
    satisfy: "Answer it with what you ran and what it showed",
    broken: ({ verdict, text, rows }) =>
      verdict === "fail" ? [] : rows.flatMap((row) => when(empty(text.answers.find((answer) => answer.row === row)?.ran ?? ""), `the question \`${row}\` has no answer`))
  },
  {
    id: "review-finding",
    satisfy: "A `fail` has at least one finding. With none, it is a `pass`, and what does not block goes in `backlog`",
    broken: ({ verdict, text }) => [
      ...when(verdict === "fail" && text.findings.length === 0, "it fails and has no finding"),
      ...when(verdict === "pass" && text.findings.length > 0, "it passes and has a finding that blocks")
    ]
  },
  {
    id: "review-finding-once",
    satisfy: "Give each finding its own id: the writer answers by it",
    broken: ({ text }) => text.findings.flatMap(({ id }, at) => when(text.findings.findIndex((one) => one.id === id) !== at, `${id} is there twice`))
  },
]
