import { Schema } from "effect"
import { AccountId, Amount } from "../../../schema/ids.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, input } from "../../fields.ts"
import { ownerWords } from "./shared.ts"

export const accountLimit = contract({
  name: "account limit",
  runsOn: "project",
  forms: {
    only: form({
      does: "The owner says how much a key may spend each month",
      input: {
        account: argument.required(AccountId, "The account"),
        // The language reads an empty text as 0, and `0x10` and `1e3` as numbers
        usd: argument.required(
          Schema.String.pipe(
            Schema.check(Schema.isPattern(/^\d+(\.\d+)?$/, { expected: "an amount, such as 40 or 12.50" })),
            Schema.decodeTo(Schema.FiniteFromString)
          ),
          "The amount, in USD"
        ),
        words: input.optionalProse(ownerWords)
      },
      output: Schema.Struct({ account: AccountId, before: Schema.NullOr(Amount), now: Amount }),
      who: ownerSide,
      writes: true,
      refusals: ["not-the-owner", "not-a-key"]
    })
  }
})
