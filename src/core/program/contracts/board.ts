import { Schema } from "effect"
import { contract, form } from "../contract.ts"
import { Text } from "./shared.ts"

export const board = contract({
  name: "board",
  runsOn: "owner",
  forms: {
    only: form({
      does: "Writes the owner's page and prints its path",
      input: {},
      output: Schema.Struct({ path: Text }),
      who: ["owner", "controller", "chat", "service"]
    })
  }
})
