import { Schema } from "effect"
import { Day } from "../../schema/ids.ts"
import { anyShell } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"

export const telemetry = contract({
  name: "telemetry",
  runsOn: "project",
  forms: {
    digest: form({
      does: "Figures of mstack itself in this project, with no text of it",
      input: { since: option.required(Day, "From this day", { value: "<date>" }) },
      /** `DigestLine`. Its lists of models and of rows are data, so whoever makes the line holds it to them. */
      output: Schema.Record(Schema.String, Schema.Json),
      many: true,
      who: anyShell
    })
  }
})
