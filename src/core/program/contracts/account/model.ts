import { Effort, PoolId, Text } from "../../../schema/ids.ts"
import { Project, RoleKey } from "../../../schema/records/project.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, input, option } from "../../fields.ts"
import { ownerWords } from "./shared.ts"

export const accountModel = contract({
  name: "account model", runsOn: "project",
  forms: {
    only: form({
      does: "The owner sets the model of a role. With no arguments, prints the table",
      input: {
        role: argument.optional(RoleKey, "A role or a role on one line, such as writer/web"),
        model: argument.optional(Text, "A model of the pool"),
        effort: option.text(Effort, "How much effort to use"),
        pool: option.text(PoolId, "An open pool of the project"),
        words: input.optionalProse(ownerWords)
      },
      output: Project.fields.roles,
      who: ownerSide,
      writes: ({ role }) => role !== undefined,
      readsInput: ({ role }) => role !== undefined,
      refusals: ["not-the-owner", "other-rev", "secret", "project-role-line", "outside-table", "reviewer-other-model", "model-without-price", "change-of-account", "same-identity", "too-many-accounts", "quota-is-no-reason"],
      together: ({ role, model, effort, pool }) => [0, 4].includes([role, model, effort, pool].filter((one) => one !== undefined).length)
        ? undefined : "Give the role, model, --effort and --pool together"
    })
  }
})
