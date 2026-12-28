import { Schema } from "effect"
import { Positive, Text } from "../../schema/ids.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, option } from "../fields.ts"

export const session = contract({
  name: "session",
  runsOn: "project",
  keepsCalls: false,
  forms: {
    show: form({
      does: "Shows a local session in Markdown, turn by turn",
      input: {
        target: argument.required(Text, "A role address for its latest session, or a session id"),
        last: option.number(Positive, "Only the last n turns", { value: "<n>" })
      },
      output: Schema.String,
      who: ownerSide,
      startsHere: () => true
    })
  }
})
