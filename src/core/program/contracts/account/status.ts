import { Schema } from "effect"
import { AccountId, ProviderId, Time } from "../../../schema/ids.ts"
import { everybody } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, option } from "../../fields.ts"

const maybe = Schema.NullOr
const { String: Text, Finite } = Schema

/** One for each window. The figures that could not be read are null, and `error` says why. */
export const AccountWindow = Schema.Struct({
  provider: ProviderId,
  account: AccountId,
  window: Text,
  minutes: maybe(Schema.Int),
  used_percent: maybe(Finite),
  left_percent: maybe(Finite),
  amount: maybe(Finite),
  cap: maybe(Finite),
  currency: maybe(Text),
  resets_at: maybe(Time),
  read_at: maybe(Time),
  source: maybe(Text),
  error: maybe(Text)
})

export const AccountNow = Schema.Struct({
  account: AccountId,
  state: Schema.Literals(["open", "spent", "unknown"]),
  window: maybe(Text),
  left_percent: maybe(Finite),
  resets_at: maybe(Time),
  used_by: Schema.Array(Schema.Struct({ project: Text, role: Text })),
  roles: Schema.Array(Schema.Struct({ role: Text, sessions: Schema.Int })),
  waiting: Schema.Int
})

export const accountStatus = contract({
  name: "account status",
  runsOn: "project",
  forms: {
    only: form({
      does: "What is left in each account, when it resets, who uses it and who waits. It only reads",
      input: {
        provider: argument.optional(ProviderId, "Only this provider"),
        account: argument.optional(AccountId, "Only this account of it"),
        all: option.flag("Every account on this computer, as when outside a project"),
        fresh: option.flag("Asks for a reading now, and waits for it up to 15 seconds")
      },
      output: Schema.Union([AccountWindow, AccountNow]),
      many: true,
      who: everybody
    })
  }
})
