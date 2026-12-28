import { Schema } from "effect"
import { ChangeKind, ChangeName, ItemId } from "../../schema/ids.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Text, Texts } from "./shared.ts"

export const open = contract({
  name: "open",
  runsOn: "project",
  forms: {
    only: form({
      does: "Opens a change: its branch, its copy of the code and its writer. Or undoes a merged one, or corrects an open one",
      input: {
        name: argument.required(ChangeName, "A name that no change had before"),
        item: option.text(ItemId, "The item of the backlog", { value: "<id>" }),
        kind: option.text(ChangeKind, "A label, if it helps: feature, fix, reshape, speed or question. Only `document` changes something: it touches only pages, and has no item", { value: "<kind>" }),
        touches: option.list("The files or folders that it will change", { value: "<paths>" }),
        after: option.list("The changes that have to merge first", { value: "<changes>" }),
        self: option.flag("You write it yourself, in your own folder"),
        no_architecture: option.flag("It touches what the project calls danger and needs no architecture. The reason goes in `why_no_architecture`"),
        replaces: option.text(ChangeName, "Another approach to the same item: abandons this change", { value: "<change>" }),
        undo: option.text(ChangeName, "Undoes this merged change", { value: "<change>" }),
        amend: option.flag("Corrects the goal, what is left out or the proof of this open change"),
        goal: input.optionalKey(Text, "What will be different when it is done"),
        left_out: input.optionalKey(Text, "What this change does not do, if somebody could expect it"),
        proof: input.optionalKey(Text, "What will show that it is done, and the case that fails today, if you know it"),
        why_no_architecture: input.optionalKey(Text, "With --no-architecture: the reason. The reviewer reads it")
      },
      output: Schema.Struct({
        change: ChangeName,
        workspace: Text,
        writer: Text,
        /** The open changes that touch the same files, and whether it is worth to say which goes first. */
        overlaps: Schema.Array(Schema.Struct({ change: ChangeName, files: Texts, after_helps: Schema.Boolean })),
        lines: Texts
      }),
      who: [...ctos, "documenter", "supervisor"],
      writes: true,
      refusals: [
        "name-used",
        "no-such-item",
        "item-not-ready",
        "item-has-change",
        "empty-field",
        "architecture-due",
        "too-many-open",
        "one-at-a-time",
        "not-your-line",
        "only-documents",
        "no-such-change",
        "not-merged",
        "already-approved",
        "in-a-batch",
        "no-key",
        "message-too-long"
      ],
      together: (given) => {
        const modes = [given.undo !== undefined && "--undo", given.amend === true && "--amend", given.replaces !== undefined && "--replaces"]
          .filter((one) => one !== false)
        if (modes.length > 1) return `${modes.join(" and ")} do not go together`
        if (given.undo !== undefined || given.amend === true) return undefined
        return given.item === undefined && given.kind !== undefined && given.kind !== "document" ? "--item is missing. Only the kind `document` has none" : undefined
      }
    })
  }
})
