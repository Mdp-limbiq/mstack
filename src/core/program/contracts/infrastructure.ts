import { Schema } from "effect"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { Text, Texts } from "./shared.ts"

export const infrastructure = contract({
  name: "infrastructure",
  runsOn: "project",
  forms: {
    read: form({
      does: "Brings what happened in production: what was measured, the releases, the bills, what a provider says and the credentials that leaked. It looks at the triggers of the current stage too. The supervisor does it at its hours",
      input: { only: option.text(Schema.Literals(["triggers", "releases", "bills", "notices", "leaks"]), "Only one part of it. The next hour of the supervisor stays as it was", { value: "part" }) },
      output: Schema.Struct({
        /** The commit of the branch. Null: there is none, so nothing is in production. */
        branch: Schema.NullOr(Text),
        /** What entered in the records. A leak only makes a message. */
        added: Schema.Int,
        /** The lines that did not fit. A flag has them. */
        left_out: Schema.Int,
        triggers: Schema.Array(Schema.Struct({ trigger: Text, reached: Text, value: Schema.NullOr(Schema.Finite), at: Schema.NullOr(Text) })),
        /** The triggers and the events that somebody was told of now. */
        told: Texts,
        /** The triggers that nobody measures. */
        missing: Texts
      }),
      who: [...ownerSide, "supervisor"],
      writes: true
    })
  }
})
