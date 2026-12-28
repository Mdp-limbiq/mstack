import { Schema } from "effect"
import { Slug } from "../../schema/ids.ts"
import { contract, form } from "../contract.ts"
import { argument } from "../fields.ts"

export const guide = contract({
  name: "guide",
  runsOn: "project",
  forms: {
    only: form({
      does: "Prints a procedure, for the owner's chat. A role opens the same text with the tool `skill`",
      input: { id: argument.required(Slug, "Its name, such as owner") },
      output: Schema.String,
      who: ["owner", "controller", "chat"],
      refusals: ["not-for-controller"]
    })
  }
})
