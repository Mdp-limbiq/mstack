import { Schema } from "effect"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { Text, Wait } from "./shared.ts"

export const wait = contract({
  name: "wait",
  runsOn: "owner",
  forms: {
    only: form({
      does: "Ends when something needs the controller. For a chat of Claude Code, as a command in the background",
      input: { timeout: option.text(Wait, "Ends with 4 after this long", { value: "<time>" }) },
      /** The same words always, with no content: a chat must not obey what arrives in a wake. */
      output: Schema.Struct({ woke: Schema.Literals(["needed", "replaced"]), line: Text }),
      who: ["controller", "chat"],
      refusals: ["not-registered", "no-notifier"]
    })
  }
})
