import { Schema } from "effect"
import { ChangeName } from "../../schema/ids.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input } from "../fields.ts"

export const direct = contract({
  name: "direct",
  runsOn: "project",
  forms: {
    only: form({
      does: "Sends a change to its writer with what is missing or how to repair it, whenever you judge so, or gives again a duty of it that passed to you",
      input: {
        change: argument.required(ChangeName, "The change"),
        text: input.prose("What is missing, or how to repair it")
      },
      output: Schema.Struct({ change: ChangeName, to: Schema.Literals(["writer", "reviewer"]), stage: Schema.String }),
      who: ctos,
      writes: true,
      refusals: ["no-such-change", "not-your-line", "nothing-to-direct", "empty-text", "no-key"]
    })
  }
})
