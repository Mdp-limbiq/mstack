import { Schema } from "effect"
import { AccountId, ProviderId } from "../../../schema/ids.ts"
import { contract, form } from "../../contract.ts"
import { argument } from "../../fields.ts"

export const accountSignIn = contract({
  name: "account sign-in",
  runsOn: "owner",
  forms: {
    only: form({
      does: "The owner signs in to Codex at a terminal to see how much of a plan is left",
      input: {
        provider: argument.required(ProviderId, "Its row in providers.yaml"),
        account: argument.required(AccountId, "The account of that provider")
      },
      output: Schema.Struct({ account: AccountId, says: Schema.String }),
      who: ["owner"],
      writes: true,
      refusals: ["not-the-owner", "no-such-account", "other-provider"]
    })
  }
})
