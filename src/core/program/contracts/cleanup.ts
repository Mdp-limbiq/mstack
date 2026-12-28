import { Schema } from "effect"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"
import { Text } from "./shared.ts"

export const cleanup = contract({
  name: "cleanup",
  runsOn: "project",
  forms: {
    only: form({
      does: "Removes what is older than `retention_days`. What has work that was not saved stays",
      input: { dry_run: option.flag("Says what it would remove, and removes nothing") },
      output: Schema.Struct({ what: Text, path: Text, removed: Schema.Boolean, why_left: Schema.optionalKey(Text) }),
      many: true,
      who: [...ownerSide, "supervisor"],
      writes: true
    })
  }
})
