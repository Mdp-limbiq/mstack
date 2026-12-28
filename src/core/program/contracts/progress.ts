import { Schema } from "effect"
import { anyShell } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { Text } from "./shared.ts"

export const progress = contract({
  name: "progress",
  runsOn: "project",
  forms: {
    only: form({
      does: "Prints how the work goes in one line when the owner asks",
      input: { all: option.flag("Of all the projects of this chat") },
      output: Schema.Struct({
        project: Text,
        line: Text,
        /** What the line says of the team, only when it does not answer or never started. */
        team_down: Schema.optionalKey(Text)
      }),
      many: true,
      who: anyShell
    })
  }
})
