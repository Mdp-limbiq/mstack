import { Schema } from "effect"
import { Address } from "../../schema/address.ts"
import { Uuid, teamRoles } from "../../schema/ids.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Sent } from "./shared.ts"

export const send = contract({
  name: "send",
  runsOn: "project",
  forms: {
    only: form({
      does: "Sends a question, a note, a reply or a stop to an address. Everything else that travels is written by the program that did it",
      input: {
        address: argument.required(Address, "Who gets it, such as general-cto or writer/invoice-dates"),
        note: option.flag("Tells something without waiting for a reply"),
        reply_to: option.text(Uuid, "The message that this answers", { value: "<id>" }),
        stop: option.flag("Stops what that role is doing now. The text is the reason"),
        text: input.prose("The text, of 8,000 characters at most")
      },
      output: Sent,
      who: [...ownerSide, ...teamRoles],
      writes: true,
      refusals: ["no-such-address", "not-your-address", "stop-not-yours", "no-such-message", "direct-it", "message-too-long", "empty-text", "no-key"],
      together: ({ note, stop, reply_to }) => {
        const modes = [note === true && "--note", stop === true && "--stop", reply_to !== undefined && "--reply-to"].filter(Boolean)
        return modes.length > 1 ? `${modes.join(" and ")} do not go together` : undefined
      }
    })
  }
})
