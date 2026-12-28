import { Schema } from "effect"
import { anyShell, ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { At, Position, Text } from "./shared.ts"

export const events = contract({
  name: "events",
  runsOn: "project",
  forms: {
    only: form({
      does: "What happened, one JSON for each line, or the figures of each day",
      input: {
        since: option.number(Position, "After this position", { value: "<seq>" }),
        follow: option.flag("Goes on giving what happens, without end", { shellOnly: true }),
        stats: option.flag("The figures of each day, in place of the events")
      },
      output: Schema.Union([
        Schema.Struct({ seq: Position, at: At, actor: Text, kind: Text, subject: Text, data: Schema.Unknown }),
        Schema.Struct({ day: Text, figures: Schema.Record(Schema.String, Schema.Unknown) })
      ]),
      many: true,
      who: [...anyShell, ...ctos],
      endsWhenStopped: ({ follow }) => follow === true,
      together: (given) => (given.stats === true && given.follow === true ? "--stats and --follow do not go together" : undefined)
    })
  }
})
