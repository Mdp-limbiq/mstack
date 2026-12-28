import { Schema } from "effect"
import { DatedId } from "../../schema/ids.ts"
import { NoticeKind } from "../../schema/records/notice.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { input, option } from "../fields.ts"
import { Texts } from "./shared.ts"

export const notifyOwner = contract({
  name: "notify-owner",
  runsOn: "project",
  forms: {
    only: form({
      does: "Tells the owner something that asks for nothing. In the owner's language: the first line is its title",
      input: {
        kind: option.required(
          NoticeKind,
          "milestone, stopped, spending or notice. The first three wake the chat",
          { value: "<kind>" }
        ),
        evidence: input.header(Texts, "Of a milestone, when it helps: what shows it"),
        text: input.prose("What happened and what changes for the user")
      },
      output: Schema.Struct({ id: DatedId }),
      who: [...ctos, "supervisor"],
      writes: true,
      refusals: ["no-key"]
    })
  }
})
