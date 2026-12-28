import { Schema } from "effect"
import { Address } from "../../schema/address.ts"
import { Slug, Time } from "../../schema/ids.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input } from "../fields.ts"
import { Sent, Text } from "./shared.ts"

export const runbook = contract({
  name: "runbook",
  runsOn: "project",
  forms: {
    report: form({
      does: "Says what this run of the runbook did",
      input: {
        name: argument.required(Slug, "The runbook"),
        text: input.key(Schema.String, "What you did, what it showed, and what you did not do"),
        stopped: input.optionalKey(Text, "Only if you stopped because of something that the runbook does not cover: what you saw. Your CTO is woken")
      },
      output: Sent,
      who: ["operator"],
      writes: true,
      refusals: ["not-your-run", "no-key"]
    }),
    run: form({
      does: "Asks for a run of a runbook now, whatever its hours are",
      input: {
        name: argument.required(Slug, "The runbook"),
        why: input.prose("What happened, and what you expect of the run. Its operator reads it")
      },
      output: Schema.Struct({ name: Slug, due_at: Time, operator: Address }),
      who: ctos,
      writes: true,
      refusals: ["no-such-runbook", "not-your-line", "run-open", "empty-text", "no-key"]
    })
  }
})
