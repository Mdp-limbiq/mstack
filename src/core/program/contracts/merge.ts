import { Schema } from "effect"
import { ChangeName } from "../../schema/ids.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"

/** One result for each change that moved. */
export const MergeResult = Schema.Struct({
  change: ChangeName,
  result: Schema.Literals(["merged", "conflict", "failed", "put-back"]),
  commit: Schema.optionalKey(Schema.String),
  text: Schema.String
})

export const merge = contract({
  name: "merge",
  runsOn: "project",
  forms: {
    only: form({
      does: "Queues reviewed changes whose checks passed and runs the merge queue",
      input: {
        run: option.flag("One pass of the queue. The supervisor runs it", { shellOnly: true })
      },
      output: MergeResult,
      many: true,
      who: ["supervisor"],
      writes: true,
      refusals: ["commit-moved", "not-the-supervisor"],
      together: ({ run }) => run === true ? undefined : "give --run"
    })
  }
})
