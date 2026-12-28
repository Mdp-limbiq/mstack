import { Schema } from "effect"
import { Day } from "../../schema/ids.ts"
import { anyShell } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { Text } from "./shared.ts"

export const capabilities = contract({
  name: "capabilities",
  runsOn: "project",
  forms: {
    only: form({
      does: "What dsh and each model can do, and which skills and tools were used",
      input: {
        probe: option.flag("Asks again, in place of printing what is known"),
        report: option.flag("Counts the skills, the tools and the subagents that were used, by role and kind of work"),
        since: option.text(Day, "With --report: from this day", { value: "<date>" })
      },
      output: Schema.Struct({
        role: Schema.NullOr(Text),
        name: Text,
        there: Schema.optionalKey(Schema.Boolean),
        count: Schema.optionalKey(Schema.Int),
        version: Schema.optionalKey(Text),
        says: Text
      }),
      many: true,
      who: anyShell,
      together: (given) => (given.since !== undefined && given.report !== true ? "--since goes with --report" : undefined)
    })
  }
})
