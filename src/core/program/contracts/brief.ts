import { Schema } from "effect"
import { Address } from "../../schema/address.ts"
import { everybody } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, option } from "../fields.ts"

export const brief = contract({
  name: "brief",
  runsOn: "project",
  forms: {
    only: form({
      does: "Prints the prompt of a role, filled in",
      input: {
        address: argument.required(Address, "Whose prompt, such as controller or writer/invoice-dates"),
        sources: option.flag("Says where each line comes from")
      },
      output: Schema.String,
      who: everybody,
      refusals: ["no-such-address", "not-the-controller"]
    })
  }
})
