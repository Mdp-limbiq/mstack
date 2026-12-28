import { Schema } from "effect"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { option } from "../fields.ts"

export const supervise = contract({
  name: "supervise",
  runsOn: "project",
  forms: {
    only: form({
      does: "Starts the project's dsh and keeps it alive. launchd or systemd runs it",
      input: {
        stop: option.flag("Lets the turns end, saves the work and ends dsh"),
        pause: option.flag("The same, and leaves dsh and the bus on, so that the owner can go on reading and answering")
      },
      /** `running`: another one has it, and it came out of its pause or of its stop. */
      output: Schema.Struct({ state: Schema.Literals(["running", "stopped", "paused"]) }),
      who: [...ownerSide, "service"],
      // The two that ask wait for an answer
      endsWhenStopped: ({ pause, stop }) => pause !== true && stop !== true,
      refusals: ["already-supervised", "temporary-folder"],
      together: (given) => (given.stop === true && given.pause === true ? "--stop and --pause do not go together" : undefined)
    })
  }
})
