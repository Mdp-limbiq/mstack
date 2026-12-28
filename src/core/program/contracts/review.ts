import { Schema } from "effect"
import { Commit, DatedId } from "../../schema/ids.ts"
import { Finding, Proposal, ReviewAnswer, Verdict } from "../../schema/records/review.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Text } from "./shared.ts"

/** The change handler consumes a required verdict. The shared command also accepts a reader's text instead. */
export const changeVerdict = {
  verdict: argument.required(Verdict, "pass or fail", { value: "pass|fail" }),
  commit: option.text(Commit, "The exact commit that was read", { value: "<sha>", filled: true }),
  answers: input.optionalKey(
    Schema.Array(ReviewAnswer),
    "Of the questions `harm` and `danger`, when your prompt has `danger`: row (its id), ran, base (what the base showed), branch (what the branch showed). Of any other, only if it helps who approves"
  ),
  findings: input.optionalKey(
    Schema.Array(Finding),
    "What blocks, one for each: id and text with the case, its frequency, recoverability, and evidence"
  ),
  backlog: input.optionalKey(
    Schema.Array(Proposal),
    "What the brief says to list, to propose as items: title, text. Do not include discarded cases"
  )
}

export const reviews = contract({
  name: "review",
  runsOn: "project",
  forms: {
    only: form({
      does: "Give a change verdict or report a reading of an architecture",
      input: {
        ...changeVerdict,
        verdict: argument.optional(Verdict, "Of a change only, pass or fail", { value: "pass|fail" }),
        architecture: option.text(DatedId, "The architecture that this session read", { value: "<slug>", filled: true }),
        text: input.optionalKey(Text, "Of an architecture, what you found")
      },
      output: Schema.Struct({
        subject: Text,
        verdict: Schema.optionalKey(Verdict),
        round: Schema.optionalKey(Schema.Int),
        /** Who has the next step now. */
        next: Text
      }),
      who: ["reviewer"],
      writes: true,
      refusals: [
        "not-your-review",
        "other-eyes",
        "review-answers",
        "review-finding",
        "review-finding-once",
        "commit-moved",
        "no-key"
      ],
      together: ({ architecture, commit, verdict, text, answers, findings, backlog }) => {
        if ((commit === undefined) === (architecture === undefined)) return "give --commit or --architecture, and not both"
        if (architecture === undefined) return verdict === undefined || text !== undefined ? "Give a verdict for a change" : undefined
        return verdict !== undefined || answers !== undefined || findings !== undefined || backlog !== undefined || !text?.trim() ? "Give only text for an architecture" : undefined
      }
    })
  }
})
