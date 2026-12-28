import { Schema } from "effect"
import { ChangeName } from "../../schema/ids.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input } from "../fields.ts"

export const abandon = contract({
  name: "abandon",
  runsOn: "project",
  forms: {
    only: form({
      does: "Closes a change without merging it. Its work is saved",
      input: {
        change: argument.required(ChangeName, "The change"),
        reason: input.prose("Why")
      },
      output: Schema.Struct({ change: ChangeName, saved: Schema.String }),
      who: ctos,
      writes: true,
      refusals: ["no-such-change", "not-your-line", "already-merged", "in-a-batch", "empty-text", "no-key"]
    })
  }
})
