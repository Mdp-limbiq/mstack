import { Effect, Result, Schema } from "effect"
import { RequestLimit } from "../schema/records/request.ts"
import { Platform } from "../services/platform.ts"
import { refuse } from "./check-text.ts"

/** As the controller gives it. */
export interface GivenLimit {
  readonly words: string
  readonly not_between?: readonly [string, string] | null
  readonly until_used_percent?: number | null
}

const whatHolds = "Give `not_between` with two hours, such as [\"22:00\", \"08:00\"], or `until_used_percent` from 1 to 100. Nothing else can be held. If the owner's words do not say it, ask"

/** With the time zone of the owner's computer. A limit that holds nothing would be accepted and then forgotten. */
export const limitOf = Effect.fnUntraced(function*(given: GivenLimit) {
  const { not_between = null, until_used_percent = null, words } = given
  if (not_between === null && until_used_percent === null) {
    return yield* refuse("request-limit", "The limit has words and nothing that can be held", whatHolds)
  }
  if (not_between !== null && not_between[0] === not_between[1]) {
    return yield* refuse("request-limit", "The two hours of the limit are the same", whatHolds)
  }
  const time_zone = yield* (yield* Platform).timeZone
  const read = Schema.decodeUnknownResult(RequestLimit)({ words, not_between, time_zone, until_used_percent })
  return Result.isSuccess(read) ? read.success : yield* refuse("request-limit", `The limit cannot be read: ${read.failure.message}`, whatHolds)
})
