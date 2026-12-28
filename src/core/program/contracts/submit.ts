import { Schema } from "effect"
import { ChangeName, Commit } from "../../schema/ids.ts"
import { contract, form } from "../contract.ts"
import { input } from "../fields.ts"
import { Text, Texts } from "./shared.ts"

export const submit = contract({
  name: "submit",
  runsOn: "project",
  forms: {
    only: form({
      does: "Hands your change over to the checks and the review, and answers with the result of the quick checks",
      input: {
        text: input.prose("Your report: what changed, what you ran and what it showed, why it is safe, what you did not do, and what you did about each finding, by its id")
      },
      output: Schema.Struct({
        change: ChangeName,
        number: Schema.Int,
        commit: Commit,
        /** `later`: ten minutes passed, or there are no quick checks. The result comes as a message. */
        checks: Schema.Literals(["passed", "failed", "later"]),
        /** On failure, the last 40 lines. */
        tail: Schema.optionalKey(Text),
        log: Schema.optionalKey(Text),
        /** Other submitted changes that it meets in the same lines. It stops nothing. */
        meets: Texts,
        lines: Texts
      }),
      who: ["general-cto", "line-cto", "infrastructure-cto", "writer", "documenter"],
      writes: true,
      refusals: [
        "no-change",
        "uncommitted-files",
        "no-new-commit",
        "conflict-with-base",
        "only-documents",
        "no-key",
        "secret"
      ]
    })
  }
})
