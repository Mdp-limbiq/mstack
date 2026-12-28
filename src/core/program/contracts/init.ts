import { Schema } from "effect"
import { contract, form } from "../contract.ts"
import { input } from "../fields.ts"
import { Text, Texts } from "./shared.ts"

export const init = contract({
  name: "init",
  runsOn: "project",
  forms: {
    only: form({
      does: "Starts mstack in a project: `mstack.yaml`, the branch of the records and the controller's folder",
      input: { project: input.prose("`project.yaml`, as the controller wrote it with the owner. A top-level `push: <remote>` gives the owner's choice for `merge.push` in `mstack.yaml`. Without it or with `push: none`, nothing is pushed") },
      output: Schema.Struct({ project: Text, written: Texts, missing: Texts }),
      who: ["owner", "controller", "chat"],
      writes: true,
      refusals: [
        "has-mstack",
        "temporary-folder",
        "yaml",
        "record-schema",
        "project-role-line",
        "no-account",
        "outside-table",
        "model-without-price",
        "same-identity",
        "too-many-accounts",
        "reviewer-other-model",
        "no-key"
      ]
    })
  }
})
