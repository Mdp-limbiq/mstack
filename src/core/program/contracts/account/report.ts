import { Schema } from "effect"
import { anyShell } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { option } from "../../fields.ts"

export const accountReport = contract({
  name: "account report",
  runsOn: "project",
  forms: {
    only: form({
      does: "What was used and what it cost, by role, by model or by architecture",
      input: {
        by: option.text(Schema.Literals(["role", "model", "architecture"]), "role, which is what it does by itself, model, or architecture: with its researchers and its readers", { value: "role|model|architecture" }),
        waits: option.flag("Also the hours that each role waited for quota", { shellOnly: true })
      },
      output: Schema.Struct({
        role: Schema.NullOr(Schema.String),
        model: Schema.NullOr(Schema.String),
        tokens_in: Schema.Int,
        tokens_cached: Schema.Int,
        tokens_written: Schema.Int,
        tokens_out: Schema.Int,
        searches: Schema.Int,
        usd: Schema.NullOr(Schema.Finite),
        changes: Schema.optionalKey(Schema.Int),
        first_reviews_passed: Schema.optionalKey(Schema.Int),
        first_reviews: Schema.optionalKey(Schema.Int),
        hours_waited: Schema.optionalKey(Schema.Finite),
        architecture: Schema.optionalKey(Schema.String),
        architecture_kind: Schema.optionalKey(Schema.NullOr(Schema.String)),
        level: Schema.optionalKey(Schema.NullOr(Schema.Int)),
        sessions: Schema.optionalKey(Schema.Int)
      }),
      many: true,
      who: [...anyShell, "general-cto"]
    })
  }
})
