import { Schema } from "effect"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { Text } from "./shared.ts"

export const rebuild = contract({
  name: "rebuild",
  runsOn: "project",
  forms: {
    only: form({
      does: "Makes the state again from the records and the branches",
      input: {},
      output: Schema.Struct({ what: Text, count: Schema.Int, says: Text }),
      many: true,
      who: ownerSide,
      writes: false,
      refusals: ["supervisor-running", "rebuild-running"]
    })
  }
})
