import { Schema } from "effect"
import { PoolId } from "../../../schema/ids.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, input, option } from "../../fields.ts"
import { ownerWords } from "./shared.ts"

export const accountPool = contract({
  name: "account pool",
  runsOn: "project",
  forms: {
    only: form({
      does: "The owner says which projects may use a pool",
      input: {
        name: argument.required(PoolId, "The pool"),
        projects: { ...option.list("all, or their names", { value: "all|<list>" }), required: true as const },
        words: input.optionalProse(ownerWords)
      },
      output: Schema.Struct({ pool: PoolId, projects: Schema.Array(Schema.String) }),
      who: ownerSide,
      writes: true,
      refusals: ["not-the-owner", "too-many-accounts", "provider-not-there"]
    })
  }
})
