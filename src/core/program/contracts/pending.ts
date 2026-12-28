import { Schema } from "effect"
import { Address } from "../../schema/address.ts"
import { DatedId, roles, Time } from "../../schema/ids.ts"
import { Pending, PendingAbout } from "../../schema/records/pending.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"

const callers = [...roles, "supervisor"] as const
const id = argument.required(DatedId, "The id printed by pending give")
const refusals = ["empty-text", "no-key", "message-too-long", "other-rev", "pending-closed"]
const close = ["no-such-pending", "not-your-pending", "one-line", ...refusals]

export const pending = contract({
  name: "pending",
  runsOn: "project",
  forms: {
    give: form({
      does: "Leaves work for yourself, for a role under your CTO address, or from the controller for the general CTO",
      input: {
        address: argument.required(Address, "Who owes it"),
        about: option.text(PendingAbout, "It ends with this change, request or architecture", { value: "<kind>/<id>" }),
        by: option.text(Time, "Start reminding at this UTC time", { value: "<time>" }),
        text: input.prose("What is owed")
      },
      output: Schema.Struct({ id: DatedId }),
      who: callers,
      writes: true,
      refusals: ["no-such-address", "not-your-address", ...refusals]
    }),
    done: form({
      does: "Closes a pending you hold and tells whoever gave it",
      input: { id, text: input.prose("One line saying what you did") },
      output: Schema.Struct({ id: DatedId, state: Schema.Literal("done") }),
      who: roles,
      writes: true,
      refusals: ["fact-holds", ...close]
    }),
    drop: form({
      does: "Withdraws a pending you gave and tells its holder",
      input: { id, text: input.prose("One line saying why") },
      output: Schema.Struct({ id: DatedId, state: Schema.Literal("dropped") }),
      who: callers,
      writes: true,
      refusals: close
    }),
    list: form({
      does: "Lists open work you hold or gave, including any whose time has yet to come",
      input: { all: option.flag("Include closed work and work whose subject ended") },
      output: Schema.Struct({
        id: DatedId, ...Pending.fields, state: Schema.Literals(["open", "done", "dropped", "ended"]), text: Schema.String
      }),
      many: true,
      who: callers
    })
  }
})
