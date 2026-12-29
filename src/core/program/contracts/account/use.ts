import { Schema } from "effect"
import { AccountId, PoolId, ProviderId, Time } from "../../../schema/ids.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, input, option } from "../../fields.ts"
import { ownerWords } from "./shared.ts"

export const accountUse = contract({
  name: "account use",
  runsOn: "project",
  forms: {
    only: form({
      does: "The owner changes the account for all roles of a provider or just one pool. With nothing, prints the accounts in use",
      input: {
        provider: argument.optional(ProviderId, "The provider"),
        account: argument.optional(AccountId, "The account, that is signed in already"),
        all: option.flag("In all the projects of the computer"),
        pool: option.text(PoolId, "Only roles of this pool, where it is open"),
        several: option.flag("The owner lifts this provider's limit of accounts at once, on this computer. From the registered chat, with the owner's words on standard input"),
        words: input.optionalProse(ownerWords)
      },
      output: Schema.Union([
        Schema.Struct({ project: Schema.String, provider: ProviderId, account: AccountId, identity: Schema.String, since: Schema.NullOr(Time), pool: Schema.optionalKey(PoolId) }),
        Schema.Struct({ project: Schema.String, provider: ProviderId, from: AccountId, to: AccountId, pool: Schema.optionalKey(PoolId) }),
        Schema.Struct({ project: Schema.String, address: Schema.String, moves: Schema.Literals(["now", "at turn end"]) }),
        /** A request with a share of the plan, that the new account cannot tell. It will stop. */
        Schema.Struct({ project: Schema.String, request: Schema.String, says: Schema.String })
      ]),
      many: true,
      who: ownerSide,
      // With no argument it only says which account each provider uses
      writes: ({ provider }) => provider !== undefined,
      readsInput: ({ provider }) => provider !== undefined,
      refusals: ["not-the-owner", "other-provider", "not-signed-in", "no-consent", "provider-not-there", "too-many-accounts", "no-key"],
      together: ({ provider, account, pool, several }) => {
        if (provider === undefined && (account !== undefined || pool !== undefined || several)) return "Give the provider and account together"
        if (provider !== undefined && account === undefined) return "say also which account"
        return undefined
      }
    })
  }
})
