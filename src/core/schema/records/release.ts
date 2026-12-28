import { Schema } from "effect"
import { Commit, Text, Time } from "../ids.ts"
import { when } from "../rule.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

// One release of the head of the reviewed base to an environment. What asks for it
// writes it `pending`, and what comes back from the other side says how it ended.

export const releaseStates = ["pending", "approved", "running", "finished", "failed", "refused", "expired"] as const
export const ReleaseState = Schema.Literals(releaseStates)
export type ReleaseState = typeof ReleaseState.Type

export const Release = Schema.Struct({
  ...base,
  state: ReleaseState,
  environment: Text,
  /** It deletes data, or changes identities or permissions. Then the whole of it is. */
  destructive: Schema.Boolean,
  /** The head when it was proposed, that its decision describes. It is neither signed nor sent. */
  shown: Commit,
  /** What the other side says that it took. */
  head: Schema.NullOr(Commit),
  approved_at: Schema.NullOr(Time),
  approved_by: Schema.optionalKey(Schema.Literal("owner")),
  words: Schema.optionalKey(Text),
  /** It went out, and nobody approved it here: production said it, and only that is known of it. */
  unapproved: Schema.optionalKey(Schema.Literal(true)),
  /** When it ended, as production said it. What ended before it says nothing new. */
  ended_at: Schema.optionalKey(Time),
  /** How it ended, in the words of who released it. What comes from production is a quote, here and in `health`. */
  result: Schema.NullOr(Text),
  /** What the health check said. */
  health: Schema.NullOr(Text),
  /** The link of its log. */
  log: Schema.NullOr(Text)
})
export type Release = typeof Release.Type

/** It ran, and somebody has to be told how. */
export const hasEnded = ({ state }: Pick<Release, "state">): boolean => state === "finished" || state === "failed"

export const releaseRecord = recordKind({
  kind: "release",
  path: oneOfMany("infrastructure/releases"),
  form: "markdown",
  header: Release,
  headings: [],
  rules: [
    {
      id: "release-approved",
      satisfy: "Write in `approved_at` when the owner approved it. One that waits for him has none",
      broken: ({ header: { approved_at, state, unapproved } }) =>
        when(state === "pending" && approved_at !== null, "it is `pending`, and says when it was approved")
          .concat(when(["approved", "running", "finished", "failed"].includes(state) && approved_at === null && unapproved !== true, `it is \`${state}\`, and nobody approved it`))
    },
    {
      id: "release-result",
      satisfy: "Write in `result` how it ended, as the other side said it",
      broken: ({ header }) => when(hasEnded(header) && header.result === null, `it is \`${header.state}\`, and does not say how it ended`)
    }
  ]
})
