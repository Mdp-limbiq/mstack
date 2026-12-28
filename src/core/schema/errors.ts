import { Schema } from "effect"
import { Text } from "./ids.ts"

/** The same everywhere. A caller may try again on `unavailable` and must not on `refused`. */
export const exitCodes = { done: 0, refused: 1, misused: 2, unavailable: 3, timeout: 4 } as const
export const ExitCode = Schema.Literals([0, 1, 2, 3, 4])
export type ExitCode = typeof ExitCode.Type

/** A rule says no, or the answer is no. Names the rule, what is wrong, and what would satisfy it. */
export class Refused extends Schema.TaggedError<Refused>()("Refused", {
  rule: Text,
  says: Text,
  satisfy: Text
}) {
  override get message() {
    return `${this.rule}: ${this.says}. ${this.satisfy}`
  }
}

/** Unknown option, bad input, an input that fails its schema. */
export class Misused extends Schema.TaggedError<Misused>()("Misused", { says: Text }) {
  override get message() {
    return this.says
  }
}

/** Git, the network, the bus or a program could not do it. Nothing is known about the result. */
export class Unavailable extends Schema.TaggedError<Unavailable>()("Unavailable", { needs: Text, says: Text }) {
  override get message() {
    return `${this.needs}: ${this.says}`
  }
}

/** Time ran out while waiting. Nothing went wrong. */
export class TimedOut extends Schema.TaggedError<TimedOut>()("TimedOut", { says: Text }) {
  override get message() {
    return this.says
  }
}

export const Failure = Schema.Union([Refused, Misused, Unavailable, TimedOut])
export type Failure = typeof Failure.Type

const codeOf = {
  Refused: exitCodes.refused,
  Misused: exitCodes.misused,
  Unavailable: exitCodes.unavailable,
  TimedOut: exitCodes.timeout
} as const

export const exitCodeOf = (failure: Failure): ExitCode => codeOf[failure._tag]
