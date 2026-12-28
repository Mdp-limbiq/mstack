import { Effect } from "effect"
import type { Address } from "../../schema/address.ts"
import { findSecrets } from "../../schema/secrets.ts"
import type { Suite } from "../../schema/ids.ts"
import type { Stage } from "../../schema/stages.ts"
import { Files } from "../../services/platform.ts"
import type { ChangeFacts } from "../../services/stages.ts"
import type { NewMessage } from "../../services/store.ts"
import { attemptsOf, fullFailed, openingCheck } from "../facts/last.ts"
import { fit } from "./fit.ts"
import { metBy } from "./met-by.ts"
import { copyTo, isNewSubmission, writerWaits } from "./who.ts"

interface Before {
  readonly stage: Stage
  readonly facts: ChangeFacts
}

interface For {
  readonly to: Address
  /** It has not been told anything of this submission. */
  readonly entered: boolean
}

/** What a failed run printed last. A log that is gone, or that has a key in it, is only named. */
export const lastLines = Effect.fnUntraced(function*(log_path: string | null) {
  const log = log_path ?? "there is no log"
  if (log_path === null) return { tail: "", log }
  const tail = yield* (yield* Files).tail(log_path, 40).pipe(Effect.catch(() => Effect.succeed("")))
  return { tail: findSecrets(tail).length === 0 ? tail : "Its last lines have what looks like a key, so they are only in the log", log }
})

export const failedRun = (facts: ChangeFacts, suite: Suite) =>
  lastLines(attemptsOf(facts, suite).filter(({ state }) => state === "failed").at(-1)?.log_path ?? null)

const checksFailed = Effect.fnUntraced(function*(facts: ChangeFacts, suite: Suite, to: Address) {
  const { change: { name: change }, last } = facts
  if (last === undefined) return []
  const body = { commit: last.commit, suite, ...(yield* failedRun(facts, suite)) }
  return [fit({ kind: "checks.failed", from: "supervisor", to, subject: change, change, body }, { all: body.log })] satisfies ReadonlyArray<NewMessage>
})

/** The full checks failed, and nobody said it yet. */
export const checksNews = (now: ChangeFacts, before: Before, { entered, to }: For) =>
  fullFailed(now) && (entered || !fullFailed(before.facts)) ? checksFailed(now, "full", to) : Effect.succeed([])

/** The same for the quick ones, when `submit` no longer waits for them. */
export const quickNews = Effect.fnUntraced(function*(now: ChangeFacts, before: Before) {
  if (now.quick !== "failed" || isNewSubmission(now, before.facts) || before.facts.quick === "failed") return []
  return (yield* writerWaits(now)) ? [] : yield* checksFailed(now, "quick", now.change.writer)
})

/** The files of a conflict, when there are more than a message takes. */
export const gitNames = "git names them when you bring the base in"

/** The full checks met the base. */
export const conflictNews = Effect.fnUntraced(function*(now: ChangeFacts, before: Before, { entered, to }: For) {
  const { change: { name: change, writer }, last } = now
  const conflict = last?.conflict ?? null
  if (conflict === null || (!entered && before.facts.last?.conflict?.base === conflict.base)) return []
  const body = { files: conflict.files, meets: yield* metBy(now, last!.commit, conflict.files) }
  return [fit({ kind: "merge.conflict", from: "supervisor", to, ...copyTo(writer, to), subject: change, change, body }, { all: gitNames })] satisfies ReadonlyArray<NewMessage>
})

/** The check that opens the review passed after `submit` had answered. */
export const openingPassed = Effect.fnUntraced(function*(now: ChangeFacts, before: Before) {
  const { change: { name: change, writer }, hasQuick, last } = now
  if (last === undefined || isNewSubmission(now, before.facts) || openingCheck(before.facts) === "passed" || (yield* writerWaits(now))) return []
  const suite = hasQuick ? "quick" : "full"
  const body = { commit: last.commit, suite, line: `The ${suite} checks passed. ${change} is with its reviewer` } as const
  return [{ kind: "checks.passed", from: "supervisor", to: writer, subject: change, change, body }] satisfies ReadonlyArray<NewMessage>
})
