import { Schema } from "effect"
import { Address } from "../address.ts"
import { AccountId, Amount, DatedId, ItemId, Level, NotRecorded, orNotRecorded, Text, Time } from "../ids.ts"
import { when } from "../rule.ts"
import { base, fromOldSystem, oneOfMany, recordKind } from "./record.ts"

export const DecisionKind = Schema.Literals(["product", "visual", "money", "deletion", "release", "method", "step"])
export type DecisionKind = typeof DecisionKind.Type

export const OptionKey = Schema.String.pipe(Schema.check(Schema.isPattern(/^[A-Z]$/, { expected: "one capital letter" })))

export const DecisionOption = Schema.Struct({
  key: OptionKey,
  text: Text,
  /** What it costs in money, when somebody says it. */
  cost: Schema.optionalKey(Schema.String),
  recommended: Schema.optionalKey(Schema.Boolean),
  /** The path of what the owner looks at to choose it: from something that runs, or a drawing. */
  picture: Schema.optionalKey(Schema.String),
  /**
   * What the owner decides by choosing it, when a program has to know it: the limit of a key, that `answer` writes, the
   * level of the project, that `record put project` looks for, or that the project ends, that `retire` looks for. No
   * program reads it in the words.
   */
  sets: Schema.optionalKey(Schema.Union([
    Schema.Struct({ account: AccountId, monthly_usd: Amount }),
    Schema.Struct({ level: Level }),
    Schema.Struct({ retire: Schema.Literal(true) })
  ]))
})
export type DecisionOption = typeof DecisionOption.Type

/** The level where the project is if the owner chooses this option. */
export const levelOf = ({ sets }: DecisionOption): Level | undefined => sets !== undefined && "level" in sets ? sets.level : undefined
/** The option that approves a release. */
export const releasing = "A"
/** Whether the project ends if the owner chooses this option. */
export const endsProject = ({ sets }: DecisionOption): boolean => sets !== undefined && "retire" in sets
/** The limit of a key that this option writes. */
export const keyLimitOf = ({ sets }: DecisionOption) => sets !== undefined && "account" in sets ? sets : undefined

export const DecisionAnswer = Schema.Struct({
  key: Schema.Union([OptionKey, Schema.Literal("other"), NotRecorded]),
  at: orNotRecorded(Time),
  /** Exactly what the owner wrote. */
  words: Text
})
export type DecisionAnswer = typeof DecisionAnswer.Type

export const DecisionState = Schema.Literals(["drafted", "asked", "answered", "withdrawn"])
export type DecisionState = typeof DecisionState.Type

export const Decision = Schema.Struct({
  ...base,
  kind: orNotRecorded(DecisionKind),
  state: DecisionState,
  asked_by: Schema.Union([Address, Schema.Literal("supervisor"), NotRecorded]),
  blocks: Schema.Array(ItemId),
  /** The decision that the owner changed with this one. */
  replaces: Schema.optionalKey(DatedId),
  /** Only a question about this proposal holds its decider. */
  architecture: Schema.optionalKey(DatedId),
  /** The release that it approves. Only `release propose` writes it, and it is what tells it from a question about releasing. */
  release: Schema.optionalKey(DatedId),
  options: orNotRecorded(Schema.Array(DecisionOption)),
  answer: Schema.NullOr(DecisionAnswer)
})
export type Decision = typeof Decision.Type

export const decisionRecord = recordKind({
  kind: "decision",
  path: oneOfMany("decisions"),
  form: "markdown",
  header: Decision,
  headings: [],
  rules: [
    {
      id: "decision-options",
      satisfy: "Give each option its own letter",
      broken: (record) => {
        const { options, state } = record.header
        if (options === "not recorded" || (fromOldSystem(record) && !["drafted", "asked"].includes(state))) return []
        return when(new Set(options.map(({ key }) => key)).size !== options.length, "two options have the same letter")
      }
    },
    {
      id: "decision-open-complete",
      satisfy: "Fill it: the owner has to answer it",
      broken: ({ header }) =>
        when(["drafted", "asked"].includes(header.state) && [header.kind, header.asked_by, header.options].includes("not recorded"), 'it is open and says "not recorded"')
    },
    {
      id: "decision-answer",
      satisfy: "`answered` has the option, the hour and the words. Any other state has `answer: null`",
      broken: ({ header }) => [
        ...when((header.state === "answered") !== (header.answer !== null), `the state is \`${header.state}\` and the answer does not go with it`),
        ...when(
          header.answer !== null &&
            !["other", "not recorded"].includes(header.answer.key) &&
            header.options !== "not recorded" &&
            !header.options.some(({ key }) => key === header.answer?.key),
          "the answer names an option that does not exist"
        )
      ]
    },
    {
      id: "decision-release",
      satisfy: "Only `release propose` writes `release`, with the options `A` for approval and `B` for refusal",
      broken: ({ header: { kind, options, release } }) =>
        when(release !== undefined && (kind !== "release" || options === "not recorded" || options.map(({ key }) => key).toSorted().join() !== "A,B"), "it approves a release, and is not of the kind `release` with the options `A` and `B`")
    },
    {
      id: "decision-sets",
      satisfy: "Only a decision of the kind `money` sets the limit of a key",
      broken: ({ header }) =>
        when(header.kind !== "money" && header.kind !== "not recorded" && header.options !== "not recorded" && header.options.some((one) => keyLimitOf(one) !== undefined), `it is of the kind \`${header.kind}\` and sets a limit`)
    }
  ]
})
