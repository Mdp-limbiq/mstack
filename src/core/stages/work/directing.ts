import { Effect } from "effect"
import { ownerText } from "../../../owner-text/index.ts"
import { giveAgain } from "../../duties/state/give-again.ts"
import { flagToRaise } from "../../duties/state/raise-flag.ts"
import { noticeToTell } from "../../duties/state/tell-owner.ts"
import { writeOwed } from "../../duties/write.ts"
import type { Call } from "../../program/contract.ts"
import { inOneLine } from "../../guidance/sentences.ts"
import { itemTitle } from "../../owner/progress.ts"
import { roleOf } from "../../schema/address.ts"
import type { Address } from "../../schema/address.ts"
import { dutyId, dutyMessageId, dutyRevision } from "../../schema/duties.ts"
import type { DutyId } from "../../schema/duties.ts"
import { Slug } from "../../schema/ids.ts"
import type { ChangeName, Uuid } from "../../schema/ids.ts"
import { reviewLimit } from "../../schema/records/review.ts"
import { endedStages } from "../../schema/stages.ts"
import type { ChangeRow } from "../../schema/tables/index.ts"
import { Duties } from "../../services/duties.ts"
import { OwnerText } from "../../services/owner-text.ts"
import { Records } from "../../services/records.ts"
import { Stages } from "../../services/stages.ts"
import type { ChangeNow } from "../../services/stages.ts"
import { Store } from "../../services/store.ts"
import type { KeptText, ProjectWrites } from "../../services/store.ts"
import { endsIt, roundsWith } from "../facts/directed.ts"
import { approvalOf, verdictOf } from "../facts/last.ts"
import { reviewDuty } from "../facts/round.ts"
import { rulingIds, rulingSubject } from "../facts/resolution.ts"
import { holdChange, keepAnswer } from "./caller.ts"
import { holdText, refuse } from "./refuse.ts"
import { sumOf } from "../../telemetry/lines.ts"

interface Target {
  readonly to: "writer" | "reviewer"
  /** The one that had passed up, and is given again. */
  readonly duty?: DutyId
  readonly escalation?: Uuid
}

/** As it is owed now. The writer handed over or was told something else since then: that is another one, and it has it. */
const passedUp = Effect.fnUntraced(function*(duty: DutyId) {
  return (yield* (yield* Duties).now).some(({ id, passed_to }) => id === duty && passed_to !== null)
})

const retryDuty = (now: ChangeNow, to: Target["to"]) => {
  if (to === "reviewer") return reviewDuty(now)
  const { facts } = now
  if (facts.reviewResolution?.state !== "confirming" || facts.quick !== "failed") return undefined
  const owed = writeOwed(now)
  if (owed?.sent_back?.by !== "checks.failed") return undefined
  return {
    duty: dutyId({ kind: "write", subject: facts.change.name, address: facts.change.writer }),
    revision: dutyRevision("write", owed)
  }
}

/** Its writer, whenever the CTO judges so. The reviewer only when its duty passed to the CTO. */
const targetOf = Effect.fnUntraced(function*(now: ChangeNow, by: Address) {
  const { facts: { change, reviewResolution }, owes, stage } = now
  if (endedStages.some((one) => one === stage)) {
    return yield* refuse("nothing-to-direct", `${change.name} is \`${stage}\``, "Nobody writes it now. What is missing is another change")
  }
  if (reviewResolution?.state === "confirming") {
    const to = stage === "writing" ? "writer" : "reviewer"
    const key = retryDuty(now, to)
    const passed = key === undefined ? undefined : yield* (yield* Store).row("duty_state", { ...key, passed_to: by })
    if (passed !== undefined) return { to, duty: passed.duty, escalation: dutyMessageId(passed) } satisfies Target
  }
  if (reviewResolution !== undefined || owes === null || (stage !== "writing" && stage !== "reviewing")) return { to: "writer" } satisfies Target
  const duty = dutyId({ kind: stage === "writing" ? "write" : "review", subject: change.name, address: owes })
  return ((yield* passedUp(duty)) ? { to: stage === "writing" ? "writer" : "reviewer", duty } : { to: "writer" }) satisfies Target
})

/** What a change used until now, for whoever decides whether it goes on. */
const usedBy = Effect.fnUntraced(function*(change: ChangeName) {
  const rows = yield* (yield* Store).rows("usage", { change })
  return `It used ${sumOf(rows, (one) => one.tokens_in + one.tokens_cached + one.tokens_written)} tokens of input and ${sumOf(rows, ({ tokens_out }) => tokens_out)} of output until now.`
})

/** Repeated direction, apart from the limit on failed verdicts. */
const flagRounds = Effect.fnUntraced(function*(change: ChangeRow, rounds: number) {
  const { name } = change
  return yield* flagToRaise(yield* Store, {
    facts: ["used", name, String(rounds)],
    subject: name,
    to: yield* (yield* Stages).ctoOf(change),
    text: `${name} had ${rounds} rounds and did not end. ${yield* usedBy(name)} It goes on. Look at why: \`direct\` says how to repair it, and ${endsIt(name)} ends it`
  })
})

/** Who is above hears of it each time that the limit is reached again: it could go on for ever and nobody would know. */
const tellAbove = Effect.fnUntraced(function*({ facts }: ChangeNow, by: Address, to: Target["to"], why: string) {
  const { item, name } = facts.change
  const { rounds, since } = roundsWith(facts, to)
  if (since === undefined || rounds % reviewLimit !== 0) return () => Effect.void
  if (roleOf(by) !== "general-cto") {
    return yield* flagToRaise(yield* Store, {
      facts: ["rounds", name, to, String(rounds)],
      subject: name,
      text: `${name} had ${rounds} rounds with its ${to}, and ${by} directs it once more. ${yield* usedBy(name)} Settle this when you know why it does not end: it may be better to abandon it, or to try another way. The reason that ${by} gave:\n\n${why}`
    })
  }
  // Nobody above it settles a flag
  const { owner_language } = (yield* (yield* Records).get("project")).value.header
  const { changeGoesRound } = yield* Effect.flatMap(OwnerText, ({ group }) => group("supervisor")).pipe(Effect.provide(ownerText(owner_language)))
  const notice = yield* noticeToTell({ kind: "stopped", name: `rounds-${name}-${rounds}`, since: Date.parse(since), ...changeGoesRound({ change: name, title: yield* itemTitle(item), to, rounds, why: inOneLine(why) }) })
  const flag = yield* flagRounds(facts.change, rounds)
  return (tx: ProjectWrites) => Effect.andThen(notice(tx), flag(tx))
})

interface Said {
  readonly by: Address
  readonly to: Target["to"]
  readonly kept: KeptText
  readonly text?: string
  /** The one that had passed up. */
  readonly duty?: DutyId | undefined
  readonly escalation?: Uuid | undefined
}

/**
 * What was said, to who has to go on with the change, in the transaction of who says it. `now` was looked at before: when
 * the change moved meanwhile nothing is written, and it gives undefined.
 */
const say = Effect.fnUntraced(function*(tx: ProjectWrites, now: ChangeNow, { by, duty, escalation, kept, text, to }: Said) {
  const stages = yield* Stages
  const { name: change } = now.facts.change
  const submission = now.facts.last?.number ?? null
  const live = yield* stages.of(change, tx)
  const { facts, stage } = live
  const justQueued = now.stage === "approving" && stage === "queued" && verdictOf(facts)?.id === verdictOf(now.facts)?.id
  if ((stage !== now.stage && !justQueued) || (facts.last?.number ?? null) !== submission || facts.last?.commit !== now.facts.last?.commit) return undefined
  const { last, reviewResolution } = facts
  const verdict = verdictOf(facts)
  const retry = escalation === undefined ? undefined : retryDuty(live, to)
  if (escalation !== undefined) {
    if (retry === undefined || duty !== retry.duty) return undefined
    const row = yield* tx.row("duty_state", { ...retry, passed_to: by })
    if (row === undefined || dutyMessageId(row) !== escalation) return undefined
  }
  const confirmed = reviewResolution?.state === "confirming" && verdict?.state === "passed" && stage !== "writing"
  if (reviewResolution !== undefined && !confirmed && !(reviewResolution.state === "confirming" && retry !== undefined)) {
    const cto = yield* stages.ctoOf(facts.change)
    if (reviewResolution.state !== "held" || !reviewResolution.canRule || by !== cto || text === undefined || last === undefined || verdict === undefined || verdict.id !== verdictOf(now.facts)?.id) {
      return yield* refuse("nothing-to-direct", `the review of ${change} is held or has its one correction`, `Only ${cto} can rule on unresolved findings at the stop. An independent confirmation is not given again`)
    }
    const store = yield* Store
    const ids = yield* rulingIds(change, last, verdict, text).pipe(
      Effect.provideService(Store, { ...store, readText: tx.readText }),
      Effect.orElseSucceed(() => undefined)
    )
    if (ids === undefined) return yield* refuse("nothing-to-direct", `the direction does not bind the unresolved findings of ${change}`, `Start with \`${rulingSubject(change, last, verdict)}\`, then give one \`finding-id: direction\` line per unresolved finding`)
  }
  const write = Effect.gen(function*() {
    if (last !== undefined && (stage === "queued" || (facts.architectureDue?.length && approvalOf(facts) !== undefined))) {
      // Once publication starts git may already have moved the base. Earlier batches recheck the row before publishing.
      for (const member of facts.batches.filter(({ result }) => result === "waiting")) {
        if (yield* tx.row("intent", { kind: "publish", subject: member.batch, done_at: null })) {
          return yield* refuse("nothing-to-direct", `${change} is entering the base`, "Wait for the result of the merge")
        }
      }
      yield* tx.remove("approval", { change, commit: last.commit })
    }
    yield* tx.insert("direction", { change, submission, to, text_path: kept.path, text_sha256: kept.sha256, one_more: reviewResolution?.state === "held", by, at: tx.at })
    // Whoever was reading it did not end it, and another session does, or reads what comes after
    yield* tx.update("review", { subject_kind: "change", subject: Slug.make(change), state: "running" }, { state: "stopped", at: tx.at })
  })
  const { now: after } = yield* stages.announce(tx, change, write)
  if (duty !== undefined) yield* giveAgain(tx, duty, retry?.revision)
  return after
})

/**
 * For whoever is not a CTO, and got a review that passed up: `direct` for that duty alone. Gives the message that has what
 * was said, or undefined when that review is not owed any more: it has its verdict, or it is of another submission.
 */
export const reviewAgain = Effect.fnUntraced(function*(tx: ProjectWrites, now: ChangeNow, said: { readonly by: Address; readonly duty: DutyId; readonly kept: KeptText; readonly escalation: Uuid }) {
  if ((yield* say(tx, now, { ...said, to: "reviewer" })) === undefined) return undefined
  const event = yield* tx.row("event", { kind: "review.requested", subject: now.facts.change.name }, { order: ["-seq"] })
  return (event?.data as { readonly message: Uuid } | undefined)?.message
})

export const directChange = Effect.fnUntraced(function*(
  { change, text }: { readonly change: ChangeName; readonly text: string },
  by: Address,
  call: Call
) {
  const store = yield* Store
  const stages = yield* Stages
  const now = yield* stages.of(change)
  yield* holdChange(by, now.facts.change)
  const target: Target = yield* targetOf(now, by)
  const { duty, escalation, to } = target
  yield* holdText(text, "Say what is missing, or how to repair it")
  const kept = yield* store.keepText(text)
  const tell = now.facts.reviewResolution === undefined ? yield* tellAbove(now, by, to, text) : () => Effect.void
  return yield* store.transaction((tx) =>
    Effect.gen(function*() {
      const after = yield* say(tx, now, { by, duty, escalation, kept, text, to })
      if (after === undefined) return yield* refuse("nothing-to-direct", `${change} moved meanwhile: it was \`${now.stage}\``, "Look at it again")
      yield* tell(tx)
      const answer = { change, to, stage: after.stage as string }
      yield* keepAnswer(tx, call, answer)
      return answer
    })
  )
})
