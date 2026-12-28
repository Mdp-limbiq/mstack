import { Schema } from "effect"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { Text } from "./shared.ts"

export const retire = contract({
  name: "retire",
  runsOn: "project",
  forms: {
    only: form({
      does: "Ends a project: saves everything, stops its team and removes its service. It deletes nothing",
      input: {},
      output: Schema.Struct({ what: Text, where: Text }),
      many: true,
      who: ownerSide,
      writes: true,
      refusals: ["open-change", "service-without-close", "no-decision"]
    })
  }
})
