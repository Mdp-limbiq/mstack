import { Schema } from "effect"
import { ChangeName, Commit } from "../../schema/ids.ts"
import { ServeSide } from "../../schema/tables/serve.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, option } from "../fields.ts"
import { Text } from "./shared.ts"

export const serve = contract({
  name: "serve",
  runsOn: "project",
  forms: {
    only: form({
      does: "Starts the product of a change, waits until it answers, and prints its address. Whoever calls can read what the product reads, so its keys have to be test keys",
      input: {
        change: argument.required(ChangeName, "The change"),
        side: option.text(Schema.Literals(["base", "branch"]), "For its reviewer, which of its two folders. Without it, branch", { value: "base|branch" }),
        stop: option.flag("Ends it")
      },
      output: Schema.Struct({
        change: ChangeName,
        side: ServeSide,
        commit: Commit,
        /** There is something in that folder with no commit. */
        unsaved: Schema.Boolean,
        /** It opens on the computer of whoever asks. Null after `--stop`. */
        url: Schema.NullOr(Text),
        log: Text,
        /** That it listens on another address than 127.0.0.1, so somebody in the same network can open it. */
        warning: Schema.optionalKey(Text)
      }),
      who: [...ownerSide, "general-cto", "line-cto", "infrastructure-cto", "writer", "reviewer", "documenter"],
      writes: true,
      refusals: ["no-serve", "no-such-change", "change-ended", "no-clone", "side-not-yours", "not-your-change", "did-not-answer"]
    })
  }
})
