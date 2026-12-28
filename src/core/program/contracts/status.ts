import { Schema } from "effect"
import { WaitsFor } from "../../schema/duties.ts"
import { AccountId, DatedId, ItemId } from "../../schema/ids.ts"
import { everybody } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument } from "../fields.ts"
import { At, Text } from "./shared.ts"

export const status = contract({
  name: "status",
  runsOn: "project",
  forms: {
    only: form({
      does: "What is happening, what waits, for what and since when",
      input: { name: argument.optional(Text, "Only this change, address or item", { value: "<change|address|item>" }) },
      output: Schema.Struct({
        about: Schema.Literals(["change", "duty", "item", "session", "check", "queue", "account", "request", "next", "product", "stage", "trigger", "credential", "sheet", "release"]),
        subject: Text,
        /** The stage of a change, or what it does now. */
        state: Text,
        /** Who owes the next step. */
        owes: Schema.optionalKey(Text),
        /** Of a trigger, the last value of its measure. Of a stage, its line in the target. */
        value: Schema.optionalKey(Text),
        /** In words. Whoever has to know what it is reads the four that follow. */
        waits_for: Schema.optionalKey(Text),
        /** When it is one of the waits of a duty. */
        waits: Schema.optionalKey(WaitsFor),
        /**
         * It waits for a place of the computer or of its account, and why there is none now. With this, `waits: account` is
         * of an account that has all its sessions at work, and not of one whose quota ended.
         */
        place: Schema.optionalKey(Text),
        /** Whose quota or place it waits for. */
        account: Schema.optionalKey(AccountId),
        /** The question that holds it. With no `waits`, the owner does not have to answer it: it was answered, or taken back. */
        decision: Schema.optionalKey(DatedId),
        /** The items that go before it. */
        items: Schema.optionalKey(Schema.Array(ItemId)),
        /** Why it waits is the sheet of the product: who has the turn in it. */
        sheet: Schema.optionalKey(Schema.Literals(["role", "owner"])),
        since: Schema.optionalKey(At),
        until: Schema.optionalKey(At),
        text: Text
      }),
      many: true,
      who: everybody,
      refusals: ["no-such-name"]
    })
  }
})
