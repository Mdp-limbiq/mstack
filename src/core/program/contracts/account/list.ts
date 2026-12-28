import { Schema } from "effect"
import { AccountId, PoolId, ProviderId } from "../../../schema/ids.ts"
import { anyShell } from "../../caller.ts"
import { contract, form } from "../../contract.ts"

export const accountList = contract({
  name: "account list",
  runsOn: "project",
  forms: {
    only: form({
      does: "The pools that are open for this project, with their accounts and their models",
      input: {},
      output: Schema.Struct({
        pool: Schema.NullOr(PoolId),
        account: AccountId,
        provider: ProviderId,
        models: Schema.Array(Schema.String),
        monthly_usd: Schema.NullOr(Schema.Finite)
      }),
      many: true,
      who: [...anyShell, "general-cto"]
    })
  }
})
