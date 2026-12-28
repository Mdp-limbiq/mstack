import { Schema } from "effect"
import { Uuid } from "../../schema/ids.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input } from "../fields.ts"

export const flag = contract({
  name: "flag",
  runsOn: "project",
  forms: {
    settle: form({
      does: "Closes a flag, after you looked at what it says",
      input: {
        id: argument.required(Uuid, "The flag, or the event of a `trigger.near`"),
        found: input.prose("What you found, and what you did about it")
      },
      output: Schema.Struct({ id: Uuid, state: Schema.Literal("settled") }),
      who: ctos,
      writes: true,
      refusals: ["no-such-flag", "not-your-line", "still-true", "empty-text", "no-key"]
    })
  }
})
