import { Schema } from "effect"
import { DatedId } from "../../schema/ids.ts"
import { ReleaseState } from "../../schema/records/release.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Text } from "./shared.ts"

/** As the host of the repository names it. It goes in the name of a record and in what is signed. */
export const Environment = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/, { expected: "the name of an environment, such as production" }))
)

const Page = Schema.String.pipe(Schema.check(Schema.isPattern(/^https:\/\/[^\s<>()`]+$/, { expected: "an address of https" })))

export const release = contract({
  name: "release",
  runsOn: "project",
  forms: {
    propose: form({
      does: "Prepares a release of the head of the reviewed base, and asks the owner for it",
      input: {
        environment: option.required(Environment, "Where it goes, as the host of the repository names it", { value: "<e>" }),
        page: option.text(Page, "The page of the provider where the owner approves it himself", { value: "<url>" })
      },
      output: Schema.Struct({ id: DatedId, decision: DatedId, environment: Text, destructive: Schema.Boolean }),
      who: ["infrastructure-cto"],
      writes: true,
      refusals: ["release-open", "no-stage", "leak-runbook", "not-reviewed"]
    }),
    approve: form({
      does: "The owner's yes to one release",
      input: {
        release: argument.required(DatedId, "The release"),
        words: input.optionalProse("Exactly what the owner wrote")
      },
      output: Schema.Struct({ release: DatedId, state: ReleaseState, environment: Text, destructive: Schema.Boolean }),
      who: ownerSide,
      writes: true,
      refusals: ["not-the-owner", "no-key", "never-shown", "release-expired"]
    })
  }
})
