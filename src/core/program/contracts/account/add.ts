import { Schema } from "effect"
import { AccountId, Amount, PoolId, ProviderId } from "../../../schema/ids.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, input, option } from "../../fields.ts"
import { ownerWords } from "./shared.ts"

export const accountAdd = contract({
  name: "account add",
  runsOn: "project",
  forms: {
    only: form({
      does: "The owner opens an account of a provider: signs in, or gives the name of a key",
      input: {
        provider: argument.required(ProviderId, "Its row in providers.yaml"),
        pool: option.text(PoolId, "The name with which the roles find it", { value: "<name>" }),
        projects: option.list("Which projects may use it: all, or their names", { value: "all|<list>" }),
        monthly_usd: option.number(Amount, "For a key: the most that it may spend in a month", { value: "<amount>" }),
        words: input.optionalProse(ownerWords)
      },
      output: Schema.Struct({ account: AccountId, provider: ProviderId, pool: Schema.NullOr(PoolId), projects: Schema.Array(Schema.String) }),
      who: ownerSide,
      writes: true,
      refusals: ["not-the-owner", "same-identity", "too-many-accounts", "provider-not-there", "no-consent", "no-monthly-cap"]
    })
  }
})
