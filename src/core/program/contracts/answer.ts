import { Schema } from "effect"
import { DatedId } from "../../schema/ids.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Progress, Text } from "./shared.ts"

export const answer = contract({
  name: "answer",
  runsOn: "project",
  forms: {
    only: form({
      does: "The owner's answer to a decision",
      input: {
        decision: argument.required(DatedId, "The decision"),
        option: option.required(
          Text,
          "The letter of the option, or `other`. For the monthly limit of a key, only a letter: another amount goes with `mstack account limit`",
          { value: "<key>" }
        ),
        words: input.prose("Exactly what the owner wrote")
      },
      output: Schema.Struct({ decision: DatedId, option: Text, state: Text, progress: Progress }),
      who: ownerSide,
      writes: true,
      // Code 3, and nothing is kept: the option sets the monthly limit of a key that is not in `accounts.yaml` any more
      refusals: [
        "no-such-decision",
        "already-answered",
        "never-shown",
        // Also `other` for the limit of a key, and an option that would lower the limit of now
        "no-such-option",
        "empty-words",
        "no-key"
      ]
    })
  }
})
