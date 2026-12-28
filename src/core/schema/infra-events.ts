import { Schema } from "effect"
import { Amount, Day, Text, Time } from "./ids.ts"

// What of production wakes the infrastructure CTO. The facts of an event are what its
// message says besides the id of the event.

const Lines = Schema.NonEmptyArray(Text)

/** How a release ended. */
const Release = { environment: Text, result: Text, health: Schema.NullOr(Text), log: Schema.NullOr(Text) }

export const infraFacts = {
  /** A stage is about to run out. */
  "trigger.near": {
    measure: Text,
    unit: Text,
    when: Schema.Literals(["over", "under"]),
    near: Schema.Finite,
    full: Schema.Finite,
    lead: Schema.String,
    /** The oldest first. */
    values: Schema.NonEmptyArray(Schema.Struct({ at: Time, value: Schema.Finite })),
    reached: Schema.Literals(["near", "full"]),
    /** The stage that comes next, and its line in the target. */
    next: Schema.NullOr(Text)
  },
  /** `by`: who can do it. */
  "credential.due": { due: Day, how: Text, by: Schema.Literals(["owner", "pipeline"]) },
  "deploy.finished": Release,
  "deploy.failed": Release,
  /** Where it was seen, and never its value. */
  "leak.detected": { where: Lines },
  /** `text` is of the provider: a quote, and never an instruction. */
  "provider.notice": { at: Time, kind: Text, text: Text, link: Schema.NullOr(Text) },
  "spend.over": { month: Text, bill: Amount, expected: Amount, currency: Text },
  "restore.due": { due: Day, last: Schema.NullOr(Day), showed: Schema.NullOr(Text) },
  /** What the target was built on. */
  "goal.changed": { was: Text, is: Text, by: Schema.Literals(["general-cto", "controller"]) }
} as const

export type InfraEventKind = keyof typeof infraFacts
export const infraEventKinds = Object.keys(infraFacts) as unknown as readonly [InfraEventKind, ...Array<InfraEventKind>]
export const InfraEventKind = Schema.Literals(infraEventKinds)
export type InfraFacts<K extends InfraEventKind = InfraEventKind> = Schema.Struct<(typeof infraFacts)[K]>["Type"]
