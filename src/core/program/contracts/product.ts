import { Schema } from "effect"
import { DatedId, MilestoneId, Slug } from "../../schema/ids.ts"
import { ProductAskState, ProductFor } from "../../schema/records/product-ask.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Progress, Text } from "./shared.ts"

/** A chat that is not the registered one is refused by the program, that says first whether the project has a sheet at all. */
const ownerChats = [...ownerSide, "chat"] as const

const ofTalk = {
  id: argument.required(DatedId, "The sheet or the trial, as `mstack inbox` prints it")
}
export const product = contract({
  name: "product",
  runsOn: "project",
  forms: {
    ask: form({
      does: "Asks the product role for a sheet, for the answer to a question about the product, or to try a milestone. A line CTO and an architect ask only questions. The answer comes as a message",
      input: {
        slug: argument.required(Slug, "A short name for it"),
        for: input.key(ProductFor, "sheet, question or trial"),
        what: input.key(Text, "What you ask, and what to look at"),
        request: input.optionalKey(DatedId, "With `sheet`: the request that it is for"),
        milestone: input.optionalKey(MilestoneId, "With `trial`: the milestone that the owner will try")
      },
      output: Schema.Struct({ id: DatedId, for: ProductFor, state: ProductAskState }),
      who: ["general-cto", "line-cto", "architect"],
      writes: true,
      together: ({ for: its, milestone, request }) =>
        (its === "sheet") !== (request !== undefined)
          ? its === "sheet" ? "a sheet is asked for a request: give `request`" : `\`request\` is only of a sheet, and this is a ${its}`
          : (its === "trial") !== (milestone !== undefined)
          ? its === "trial" ? "a trial is of a milestone: give `milestone`" : `\`milestone\` is only of a trial, and this is a ${its}`
          : undefined,
      refusals: [
        "not-for-this-project",
        "only-general-cto",
        "no-such-request",
        "not-confirmed",
        "empty-field",
        "record-headings-in-text",
        "no-key"
      ]
    }),
    answer: form({
      does: "Answers what this session was asked. Which keys it takes depends on that: a sheet, a question or a trial",
      input: {
        id: argument.required(DatedId, "What was asked", { filled: true }),
        text: input.optionalKey(Text, "Of a sheet: its body, with the headings that help to talk it through"),
        answer: input.optionalKey(Text, "Of a question, the answer. Of a trial, what you tried and what you saw, what the owner can try, and where it runs")
      },
      output: Schema.Struct({ id: DatedId, state: ProductAskState, to: Text }),
      who: ["product"],
      writes: true,
      refusals: [
        "not-your-ask",
        "ask-over",
        "already-answered",
        "record-headings-in-text",
        "empty-field",
        "no-key"
      ]
    }),
    reply: form({
      does: "Sends to the product role what the owner said of the sheet, whole. The role reads it and answers with the sheet again",
      input: {
        ...ofTalk,
        understood: input.header(Schema.String, "Only if it helps: what you understood. It is read as yours, and not as the owner's words"),
        words: input.prose("What the owner said, exactly as they wrote it")
      },
      output: Schema.Struct({ id: DatedId, progress: Progress }),
      who: ownerChats,
      writes: true,
      refusals: [
        "not-for-this-project",
        "not-registered",
        "no-such-ask",
        "empty-words",
        "sheet-closed",
        "no-key"
      ]
    }),
    close: form({
      does: "The owner agrees with exactly this sheet, or answers a trial. The general CTO goes on",
      input: {
        ...ofTalk,
        text: option.text(Text, "Of a sheet: the hash of its mark, that `inbox` prints", { value: "<hash>" }),
        words: input.prose("Exactly what the owner wrote")
      },
      output: Schema.Struct({ id: DatedId, state: Text, progress: Progress }),
      who: ownerChats,
      writes: true,
      refusals: [
        "not-for-this-project",
        "not-registered",
        "no-such-ask",
        "empty-words",
        "sheet-closed",
        "text-changed",
        "never-shown",
        "no-key"
      ]
    })
  }
})
