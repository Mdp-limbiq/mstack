import { Schema } from "effect"
import { AccountId } from "../../../schema/ids.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument } from "../../fields.ts"

export const accountCheck = contract({
  name: "account check",
  runsOn: "project",
  forms: {
    only: form({
      does: "Tries an account now with one short request, for example after paying",
      input: { account: argument.required(AccountId, "The account") },
      output: Schema.Struct({
        account: AccountId,
        state: Schema.Literals(["open", "unknown"]),
        until: Schema.NullOr(Schema.String),
        says: Schema.String
      }),
      who: ownerSide,
      refusals: ["no-such-account", "account-spent", "not-signed-in"]
    })
  }
})
