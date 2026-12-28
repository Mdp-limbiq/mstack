import { Effect, Option } from "effect"
import type { ChangeName } from "../../schema/ids.ts"
import { Stages } from "../../services/stages.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import { failedRun } from "../say/checks.ts"
import { isSession } from "./caller.ts"
import { laterAnswer } from "./hand-over.ts"
import type { HandedOver } from "./hand-over.ts"

/** How long a tool keeps its session. */
const longest = "10 minutes"

const ended = Effect.fnUntraced(function*(change: ChangeName, number: number) {
  const { facts } = yield* (yield* Stages).of(change)
  // Another submission, or the end of the change: nobody needs this result
  if (facts.last?.number !== number || facts.change.state !== "open") return facts
  return facts.quick === "passed" || facts.quick === "failed" ? facts : undefined
})

const move = Effect.fnUntraced(function*(session: string, from: "busy" | "waiting", to: "busy" | "waiting") {
  if (isSession(session)) yield* (yield* Store).transaction((tx) => tx.update("session", { id: session, state: from }, { state: to }))
})

/**
 * While the session is `waiting`, the end of the checks writes no message to it, because this answers. So when the time
 * passes the session goes back first and the facts are looked at once more: the result is said here or in a message, and
 * never in none.
 */
const waitFor = Effect.fnUntraced(function*({ change, number }: HandedOver, session: string) {
  const store = yield* Store
  const first = yield* Effect.acquireUseRelease(
    move(session, "busy", "waiting"),
    () => Effect.timeoutOption(store.waitFor(ended(change, number)), longest),
    () => Effect.ignore(move(session, "waiting", "busy"))
  )
  return Option.getOrUndefined(first) ?? (yield* ended(change, number))
})

const answerOf = Effect.fnUntraced(function*(handed: HandedOver, facts: ChangeFacts | undefined) {
  const { hasQuick: _, lines, ...rest } = handed
  if (facts === undefined || facts.last?.number !== handed.number) return laterAnswer(handed)
  if (facts.quick === "passed") {
    return { ...rest, checks: "passed" as const, lines: [...lines, `The quick checks passed. ${handed.change} goes to its reviewer, and the full checks run beside it`] }
  }
  if (facts.quick !== "failed") return laterAnswer(handed)
  const { log, tail } = yield* failedRun(facts, "quick")
  return { ...rest, checks: "failed" as const, tail, log, lines: [...lines, "The quick checks failed twice. Repair it and hand it over again"] }
})

export const waitChecks = Effect.fnUntraced(function*(handed: HandedOver, session: string) {
  return yield* answerOf(handed, handed.hasQuick ? yield* waitFor(handed, session) : undefined)
})
