import { Schema } from "effect"
import { DatedId, Text as Answer } from "../../schema/ids.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input } from "../fields.ts"
import { Text } from "./shared.ts"

const Question = Schema.Struct({
  question: Text,
  known: Text,
  /** `other` is a second opinion: a model that is not the one of who asks. */
  model: Schema.optionalKey(Schema.Literals(["any", "other"]))
})

export const research = contract({
  name: "research",
  runsOn: "project",
  forms: {
    ask: form({
      does: "Sends one or more questions at once, each to its own researcher",
      input: {
        questions: input.ndjson(
          Schema.Array(Question),
          "question, known (what you already know), and `model: other` for a second opinion"
        )
      },
      output: Schema.Struct({
        id: DatedId,
        question: Text
      }),
      many: true,
      who: [...ctos, "architect", "product"],
      writes: true,
      refusals: ["no-questions", "research-question", "no-key"]
    }),
    answer: form({
      does: "Answers the question of this session",
      input: {
        id: argument.required(DatedId, "The question", { filled: true }),
        answer: input.key(Answer, "The answer")
      },
      output: Schema.Struct({
        id: DatedId,
        to: Text
      }),
      who: ["researcher"],
      writes: true,
      refusals: ["not-your-question", "already-answered", "no-key"]
    })
  }
})
