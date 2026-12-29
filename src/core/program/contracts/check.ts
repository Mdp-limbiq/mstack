import { Schema } from "effect"
import { Commit, Suite, TreeKey } from "../../schema/ids.ts"
import { contract, form } from "../contract.ts"
import { argument, option } from "../fields.ts"
import { At, Text, Texts } from "./shared.ts"

export const check = contract({
  name: "check",
  runsOn: "project",
  forms: {
    only: form({
      does: "Runs the project's checks on one commit. Reuses a pass on the same tree by default",
      input: {
        commit: argument.optional(Commit, "The commit. Without it, the last one of your change or of the base"),
        suite: option.text(Suite, "quick, or full. Without it, quick when the project has them", { value: "quick|full" }),
        own: option.flag("Tries the checks in this commit's mstack.yaml. The result does not count for merge"),
        again: option.flag("Runs them also if this tree already passed"),
        detach: option.flag("Does not wait: the result comes as a message")
      },
      output: Schema.Struct({
        commit: Commit,
        suite: Suite,
        state: Schema.Literals(["passed", "failed", "running"]),
        tree_key: Schema.optionalKey(TreeKey),
        seconds: Schema.optionalKey(Schema.Finite),
        /** This tree had passed before, on this day. */
        passed_at: Schema.optionalKey(At),
        tail: Schema.optionalKey(Text),
        log: Schema.optionalKey(Text),
        lines: Texts
      }),
      who: ["owner", "controller", "supervisor", "general-cto", "line-cto", "infrastructure-cto", "writer", "reviewer", "documenter"],
      writes: true,
      refusals: ["no-such-commit", "conflict-with-base", "changed-files"]
    })
  }
})
