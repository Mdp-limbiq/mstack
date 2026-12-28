import { Schema } from "effect"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { ChatTool, Text, Texts } from "./shared.ts"

export const controller = contract({
  name: "controller",
  runsOn: "owner",
  forms: {
    here: form({
      does: "Registers this chat as the controller of one project, or of several",
      input: {
        tool: option.required(ChatTool, "The application of this chat: claude or codex", { value: "claude|codex" }),
        project: option.list("The project. More than one makes a portfolio", { value: "<path>" }),
        host: option.text(Text, "The server where the project is, as ~/.ssh/config names it", { value: "<server>" }),
        narrow: option.flag("Writes what this chat may run, in the settings of its folder. Only after the owner saw the list and said yes")
      },
      output: Schema.Struct({
        projects: Texts,
        chat: Text,
        /** The chat that was registered before, if it was another one. */
        replaced: Schema.NullOr(Text),
        /** Each with the command or the edit that gives it. */
        missing: Schema.Array(Schema.Struct({ what: Text, fix: Text })),
        /** Where a release is approved in this chat: what its settings would have, and whether they have it. */
        limits: Schema.Array(Schema.Struct({ file: Text, adds: Texts, keeps: Texts, written: Schema.Boolean }))
      }),
      who: ["owner", "controller", "chat"],
      writes: true,
      refusals: ["no-chat-id", "no-project", "folder-in-project", "sandbox-cannot-write"]
    })
  }
})
