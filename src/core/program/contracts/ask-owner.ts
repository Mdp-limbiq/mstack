import { Schema } from "effect"
import { DatedId } from "../../schema/ids.ts"
import { DecisionKind, DecisionOption } from "../../schema/records/decision.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { input } from "../fields.ts"
import { Text, Texts } from "./shared.ts"

export const askOwner = contract({
  name: "ask-owner",
  runsOn: "project",
  forms: {
    only: form({
      does: "Asks the owner for a decision. In the owner's language, with one subject and one concrete case",
      input: {
        architecture: input.optionalKey(DatedId, "Shows the owner this architecture as it is now, with its points and what its readers found, to close it. The program writes the question and the options"),
        kind: input.optionalKey(
          DecisionKind,
          "product, visual, money, deletion, release, method or step. A step is something that only the owner can do in an account"
        ),
        question: input.optionalKey(Text, "The question, in one sentence"),
        case: input.optionalKey(Text, "A concrete case of this product"),
        options: input.optionalKey(
          Schema.Array(DecisionOption),
          "Each option has a distinct capital letter as key and a text. It can include cost, recommended and picture. An option that sets the project level has sets: { level: <level> }. The one that ends the project has sets: { retire: true }"
        ),
        blocks: input.optionalKey(Texts, "The items that wait for it"),
        replaces: input.optionalKey(DatedId, "The answered decision that the owner is changing with this one")
      },
      together: ({ architecture, kind, question, options, case: example, blocks }) => {
        if (architecture === undefined) return kind === undefined || question === undefined || options === undefined ? "Give kind, question and options, or architecture" : undefined
        return [kind, question, options, example, blocks].some((one) => one !== undefined) ? "The program supplies the question and options for an architecture" : undefined
      },
      output: Schema.Struct({ id: DatedId, answered: Schema.optionalKey(Text) }),
      who: [...ctos, "supervisor"],
      writes: true,
      refusals: [
        "no-such-architecture",
        "decision-question",
        "decision-options",
        "decision-sets",
        "only-money-or-step",
        "no-such-item",
        "no-such-decision",
        "no-key"
      ]
    })
  }
})
