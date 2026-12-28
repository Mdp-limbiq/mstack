import { Schema } from "effect"
import { ProviderId } from "../../../schema/ids.ts"
import { anyShell } from "../../caller.ts"
import { contract, form } from "../../contract.ts"

export const accountProviders = contract({
  name: "account providers",
  runsOn: "project",
  forms: {
    only: form({
      does: "What each provider allows and needs, and the limits of compaction that follow from it",
      input: {},
      output: Schema.Struct({
        provider: ProviderId,
        /** The row of providers.yaml, with the price of every model that it reaches. */
        row: Schema.Record(Schema.String, Schema.Unknown),
        compact_at: Schema.Record(Schema.String, Schema.Int)
      }),
      many: true,
      who: [...anyShell, "general-cto"]
    })
  }
})
