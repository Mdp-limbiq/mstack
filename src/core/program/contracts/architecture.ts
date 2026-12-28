import { Schema } from "effect"
import { DatedId, ItemId, Slug } from "../../schema/ids.ts"
import { ArchitectureKind } from "../../schema/records/architecture.ts"
import { StageId } from "../../schema/records/architecture-stage.ts"
import { NewCondition } from "../../schema/records/architecture-target.ts"
import { NeededCredential } from "../../schema/records/credentials.ts"
import { ctos } from "../caller.ts"
import { contract, form } from "../contract.ts"
import { argument, input, option } from "../fields.ts"
import { formRefusals } from "./record.ts"
import { Text, Texts } from "./shared.ts"

const state = Schema.Struct({ id: DatedId, state: Text, rev: Schema.Int })

const StageNumber = Schema.FiniteFromString.pipe(Schema.check(Schema.isInt(), Schema.isGreaterThan(0)))

export const architecture = contract({
  name: "architecture",
  runsOn: "project",
  forms: {
    ask: form({
      does: "Asks an architect for an architecture",
      input: {
        slug: argument.required(Slug, "A short name for it"),
        problem: input.key(Text, "The problem"),
        must_hold: input.optionalKey(Texts, "What has to hold"),
        left_out: input.optionalKey(Text, "What it does not cover"),
        items: input.optionalKey(Schema.Array(ItemId), "The items that it is for"),
        kind: option.text(ArchitectureKind, "`target`, the system at the goal and the way there; `stage`, one step of it; or `change`, that is any other. `change` without it", {
          value: "target|stage|change"
        }),
        stage: input.optionalKey(StageId, "Of the kind `stage`: which one, `<n>-<slug>` as the target has it. The current one or the next one")
      },
      together: ({ kind, stage }) => (kind === "stage") !== (stage !== undefined) ? "Give stage with --kind stage" : undefined,
      output: state,
      who: ctos,
      writes: true,
      refusals: ["no-such-item", "no-key"]
    }),
    submit: form({
      does: "Hands your architecture to who decides it",
      input: {
        slug: argument.required(DatedId, "The architecture", { filled: true }),
        text: input.key(Text, "The whole text, with its sections, and what changed since the last hand-over"),
        model: input.optionalKey(Text, "Path to a formal model"),
        points: input.optionalKey(Schema.Array(Slug), "The critical points that it decides, by name. You wrote each one with `record put architecture-point`"),
        conditions: input.optionalKey(
          Schema.Array(NewCondition),
          "What it found that the system has to meet, and the target does not say: says, source, affects (parts of it, and points)"
        ),
        credentials: input.optionalKey(
          Schema.Array(NeededCredential),
          "The credentials that it needs, by name and never by value, also what nobody created yet: name, rotation ({ due, how }, or { expires } if it ends by itself), logged_in. Not the keys of the tests"
        ),
        target: input.optionalKey(Text, "Of a target: the whole text of `target.md` as it will be, its header in YAML and its headings. Its `rev` is the one that you read, or 0"),
        stage: input.optionalKey(Text, "Of a stage: the whole text of its file as it will be, its header in YAML and its headings")
      },
      output: state,
      who: ["architect"],
      writes: true,
      refusals: ["not-your-architecture", "no-such-architecture", "no-such-record", "not-your-record", "other-rev", ...formRefusals, "no-key"]
    }),
    read: form({
      does: "Asks for one reader, that is another session and sees none of the reasoning",
      input: {
        slug: argument.required(DatedId, "The architecture"),
        whole: option.flag("Read it as a whole"),
        point: option.text(Slug, "Read only this point and its decision")
      },
      together: ({ point, whole }) => point !== undefined && whole ? "Give either --whole or --point" : undefined,
      output: Schema.Struct({ reader: Text, pending: DatedId }),
      who: [...ctos, "architect"],
      writes: true,
      refusals: ["not-your-architecture", "no-such-architecture", "no-such-record", "not-your-record", "no-key"]
    }),
    decide: form({
      does: "Closes an architecture that was handed over. A target, and one of High risk, only with the owner's answer",
      input: {
        slug: argument.required(DatedId, "The architecture"),
        decision: option.text(DatedId, "The owner's answer to ask-owner with architecture"),
        why: input.optionalProse("The words of the deciding CTO")
      },
      output: state,
      who: ctos,
      writes: true,
      refusals: ["no-such-architecture", "not-the-decider", "waits-for-owner", "text-changed", "other-rev", "empty-text", "no-key"]
    }),
    drop: form({
      does: "Ends an architecture that nobody needs any more, with nothing in its place",
      input: {
        slug: argument.required(DatedId, "The architecture"),
        why: input.prose("Why nobody needs it")
      },
      output: state,
      who: ctos,
      writes: true,
      refusals: ["no-such-architecture", "empty-text", "no-key"]
    }),
    move: form({
      does: "The project is in the next stage from now on",
      input: {
        n: argument.required(StageNumber, "The number of the stage"),
        evidence: input.key(Texts, "One line for each thing of the transition, with what shows that it is done")
      },
      output: Schema.Struct({ stage: Text, left: Text }),
      who: ["infrastructure-cto"],
      writes: true,
      refusals: [
        "no-target",
        "not-the-next",
        "stage-being-written",
        "no-such-stage",
        "transition",
        "empty-field",
        "no-key"
      ]
    })
  }
})
