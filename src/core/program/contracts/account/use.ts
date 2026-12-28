import { Schema } from "effect"
import { AccountId, ProviderId, Time } from "../../../schema/ids.ts"
import { ownerSide } from "../../caller.ts"
import { contract, form } from "../../contract.ts"
import { argument, input, option } from "../../fields.ts"
import { ownerWords } from "./shared.ts"

export const accountUse = contract({
  name: "account use",
  runsOn: "project",
  forms: {
    only: form({
      does: "The owner changes the account of a provider, for all its roles. With nothing, prints which one each provider uses",
      input: {
        provider: argument.optional(ProviderId, "The provider"),
        account: argument.optional(AccountId, "The account, that is signed in already"),
        all: option.flag("In all the projects of the computer"),
        words: input.optionalProse(ownerWords)
      },
      output: Schema.Union([
        Schema.Struct({ project: Schema.String, provider: ProviderId, account: AccountId, identity: Schema.String, since: Schema.NullOr(Time) }),
        Schema.Struct({ project: Schema.String, provider: ProviderId, from: AccountId, to: AccountId }),
        Schema.Struct({ project: Schema.String, address: Schema.String, moves: Schema.Literals(["now", "at turn end"]) }),
        /** A request with a share of the plan, that the new account cannot tell. It will stop. */
        Schema.Struct({ project: Schema.String, request: Schema.String, says: Schema.String })
      ]),
      many: true,
      who: ownerSide,
      // With no argument it only says which account each provider uses
      writes: ({ provider }) => provider !== undefined,
      readsInput: ({ provider }) => provider !== undefined,
      refusals: ["not-the-owner", "other-provider", "not-signed-in", "no-consent", "provider-not-there", "too-many-accounts"],
      together: (given) => (given.provider !== undefined && given.account === undefined ? "say also which account" : undefined)
    })
  }
})
