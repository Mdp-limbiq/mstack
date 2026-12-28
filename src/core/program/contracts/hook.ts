import { Schema } from "effect"
import { anyShell } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { ChatTool } from "./shared.ts"

export const hook = contract({
  name: "hook",
  runsOn: "owner",
  forms: {
    only: form({
      does: "What the hooks of the owner's chat call",
      input: {
        event: argument.required(
          Schema.Literals(["start", "prompt", "stop"]),
          "start: the chat starts, is opened again or was compacted. prompt: the owner writes. stop: the answer ends"
        ),
        tool: option.required(ChatTool, "claude or codex", { value: "claude|codex" }),
        given: input.optionalProse("The JSON that the application gives to its hooks")
      },
      /** What the application adds to the conversation, in the form that it asks for. Empty adds nothing. */
      output: Schema.String,
      /**
       * It has no refusals: what it asks for goes in the output, with code 0. The applications ignore a 1, and with a 2 they
       * throw away what the owner wrote.
       */
      who: anyShell
    })
  }
})
