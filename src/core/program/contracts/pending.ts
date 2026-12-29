import { Schema } from "effect"
import { Address } from "../../schema/address.ts"
import { DatedId, roles, Time } from "../../schema/ids.ts"
import { Pending, PendingAbout } from "../../schema/records/pending.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"

const callers = [...roles, "supervisor"] as const
const id = argument.required(DatedId, "The id printed by pending give")
const refusals = ["empty-text", "no-key", "message-too-long", "other-rev", "pending-closed"]
const change = ["no-such-pending", "not-your-pending", "one-line", ...refusals]

export const pending = contract({
  name: "pending",
  runsOn: "project",
  forms: {
    give: form({
      does: "Leaves work for yourself, for a role under your CTO address, or from the controller for the general CTO. It is owed from now: its holder is reminded until it is done, and after a few turns it goes up as work that nobody finished. Work that waits for something that has not happened takes `--by`. Put off an existing pending with `pending later`",
      input: {
        address: argument.required(Address, "Who owes it"),
        about: option.text(PendingAbout, "It ends with this change, request or architecture", { value: "<kind>/<id>" }),
        by: option.text(Time, "Start reminding at this UTC time. For work that waits for the owner or for another role: when to look again", { value: "<time>" }),
        text: input.prose("What is owed")
      },
      output: Schema.Struct({ id: DatedId }),
      who: callers,
      writes: true,
      refusals: ["no-such-address", "not-your-address", ...refusals]
    }),
    later: form({
      does: "Puts off a pending you hold or gave. At that hour its holder owes it again",
      input: {
        id,
        by: option.required(Time, "Start reminding again at this future UTC time", { value: "<time>" }),
        text: input.optionalProse("One line saying what it waits for")
      },
      output: Schema.Struct({ id: DatedId, state: Schema.Literal("open"), by: Time }),
      who: callers,
      writes: true,
      refusals: change
    }),
    done: form({
      does: "Closes a pending you hold and tells whoever gave it",
      input: { id, text: input.prose("One line saying what you did") },
      output: Schema.Struct({ id: DatedId, state: Schema.Literal("done") }),
      who: roles,
      writes: true,
      refusals: ["fact-holds", ...change]
    }),
    drop: form({
      does: "Withdraws a pending you gave and tells its holder",
      input: { id, text: input.prose("One line saying why") },
      output: Schema.Struct({ id: DatedId, state: Schema.Literal("dropped") }),
      who: callers,
      writes: true,
      refusals: change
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
