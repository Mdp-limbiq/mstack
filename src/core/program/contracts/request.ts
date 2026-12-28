import { Schema } from "effect"
import { DatedId, ItemId } from "../../schema/ids.ts"
import { RequestRisk } from "../../schema/records/request.ts"
import { ownerSide } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { Progress, Text, Texts } from "./shared.ts"

/** As the owner said it, and what it means in hours or in percent. The program adds the time zone. */
const Limit = Schema.Struct({
  words: Text,
  not_between: Schema.optionalKey(Schema.NullOr(Schema.Tuple([Schema.String, Schema.String]))),
  until_used_percent: Schema.optionalKey(Schema.NullOr(Schema.Finite))
})

const State = Schema.Struct({ id: DatedId, state: Text, progress: Progress })
const id = argument.required(DatedId, "The request")

export const request = contract({
  name: "request",
  runsOn: "project",
  forms: {
    draft: form({
      does: "Keeps what the owner asked for, or corrects it, until the owner confirms it. Nobody works on a draft",
      input: {
        id: argument.optional(DatedId, "Corrects this one, or proposes another limit for it"),
        limit: input.header(Schema.NullOr(Limit), "Only if the owner put one: words, not_between, until_used_percent"),
        product: input.header(Schema.NullOr(Schema.String), "Only if the owner asks for the product role: their words"),
        text: input.prose("The whole request, with what will be seen when it is done")
      },
      output: Schema.Struct({ id: DatedId, text: Text, limit: Schema.NullOr(Text), product: Schema.NullOr(Text), hash: Text }),
      who: ownerSide,
      writes: true,
      refusals: ["not-for-this-project", "no-such-request", "already-taken", "request-limit", "request-text", "no-key"]
    }),
    confirm: form({
      does: "The owner agreed with exactly this text. The team starts",
      input: { id, text: option.required(Text, "The hash that `draft` printed", { value: "<hash>" }) },
      output: State,
      who: ownerSide,
      writes: true,
      refusals: ["no-such-request", "text-changed", "already-taken"]
    }),
    withdraw: form({
      does: "The owner does not want it any more. The general CTO is told, if its team works on it",
      input: { id },
      output: State,
      who: ownerSide,
      writes: true,
      refusals: ["no-such-request", "already-taken"]
    }),
    accept: form({
      does: "It was tried, and it holds",
      input: { id, tried: input.optionalProse("What was opened or run, and what it showed") },
      output: State,
      who: ownerSide,
      writes: true,
      refusals: ["no-such-request", "not-done"]
    }),
    return: form({
      does: "It was tried, and it does not hold. Goes back to the general CTO",
      input: { id, tried: input.prose("What was opened or run, what it showed, and what did not hold") },
      output: State,
      who: ownerSide,
      writes: true,
      refusals: ["no-such-request", "not-done"]
    }),
    take: form({
      does: "Ties a confirmed request to the items that do it. On one that is taken, adds items or changes its risk",
      input: { id, items: input.optionalKey(Texts, "The id of each item"), risk: input.optionalKey(RequestRisk, "The risk of the request") },
      output: Schema.Struct({ id: DatedId, state: Text, items: Schema.Array(ItemId) }),
      who: ["general-cto"],
      writes: true,
      refusals: ["no-such-request", "not-confirmed", "request-items", "no-such-item", "milestone-not-open"]
    }),
    done: form({
      does: "Says that a request is finished",
      input: { id, evidence: input.optionalKey(Texts, "What was run and what it showed, one line for each condition of the request") },
      output: Schema.Struct({ id: DatedId, state: Text, evidence: Texts }),
      who: ["general-cto"],
      writes: true,
      refusals: ["no-such-request", "not-taken", "items-not-done"]
    })
  }
})
