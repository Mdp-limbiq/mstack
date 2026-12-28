import { Schema } from "effect"
import { Port } from "../../schema/ids.ts"
import { anyShell } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { At, Mark, Position, Progress, Text } from "./shared.ts"

/** In the order in which they are shown. `more` counts the decisions that wait after the one that is shown. */
export const InboxItem = Schema.Struct({
  project: Text,
  mark: Mark,
  class: Schema.Literals(["decision", "product", "team", "request-done", "notice", "request-draft"]),
  /** Whole, in the owner's language, ready to show. For a decision it has its case and its options. */
  text: Text,
  question: Schema.optionalKey(Text),
  since: At,
  /** The program that closes it, with its arguments. */
  next: Text,
  more: Schema.optionalKey(Schema.Int)
})

/** What `--follow` gives, one for each line, for the notifier of another computer. */
export const InboxSignal = Schema.Union([
  Schema.Struct({ version: Text }),
  Schema.Struct({ seq: Position, mark: Mark, kind: Text, wakes: Schema.Boolean }),
  /** That the connection is alive, and the ports of the products that are running there. */
  Schema.Struct({ at: At, serving: Schema.Array(Port) })
])

export const inbox = contract({
  name: "inbox",
  runsOn: "project",
  forms: {
    only: form({
      does: "What needs the owner or the controller",
      input: {
        all: option.flag("Of all the projects of this chat, one decision at a time"),
        shown: option.text(Mark, "This was shown to the owner", { value: "<mark>" }),
        follow: option.flag("Goes on giving what arrives, as NDJSON, without end"),
        after: option.number(Position, "With --follow: from which position", { value: "<seq>" })
      },
      output: Schema.Union([InboxItem, InboxSignal, Schema.Struct({ progress: Progress })]),
      many: true,
      who: anyShell,
      writes: ({ shown }) => shown !== undefined,
      // What the server refused of what was kept is only on this computer
      startsHere: ({ follow, shown }) => follow !== true && (shown === undefined || shown.startsWith("refused/")),
      endsWhenStopped: ({ follow }) => follow === true,
      refusals: ["text-changed", "not-registered"],
      together: (given) =>
        given.after !== undefined && given.follow !== true
          ? "--after goes with --follow"
          : given.shown !== undefined && (given.follow === true || given.all === true)
          ? "--shown goes alone"
          : undefined
    })
  }
})
