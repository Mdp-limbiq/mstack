import { Effect } from "effect"
import { itemTitle } from "../../core/owner/progress.ts"
import { requestTitle, shorten } from "../../core/owner/titles.ts"
import { idOfPending, textOf } from "../../core/pending/now.ts"
import { titleOf } from "../../core/schema/body.ts"
import { Address, roleOf } from "../../core/schema/address.ts"
import { dutyKinds } from "../../core/schema/duties.ts"
import type { OwedNow } from "../../core/services/duties.ts"
import { ChangeName } from "../../core/schema/ids.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"
import { settings } from "../../core/settings.ts"
import { directionsTo, passedReview } from "../../core/stages/facts/directed.ts"
import type { Settings } from "../../core/schema/settings.ts"
import { textsForOwner } from "./owner.ts"

/**
 * Why a duty is with the role above. `unanswered`: that role was told, and said nothing yet. `fell`: its session takes dsh
 * down each time that it comes back. `opening`: and this one when it is opened.
 */
export type Why = "undone" | "unanswered" | "fell" | "opening" | "stopped"

/** To whom a duty passes, and what its message says of it. */
export interface PassedTo {
  readonly to: Address
  readonly owed: string
  readonly attempts: ReadonlyArray<string>
}

/** The same reason goes in the session and in the escalation. */
export const crashReasons = ({ resume_failures, resume_seconds, opening_failures }: Settings["duties"]) => {
  const times = (n: number) => n === 2 ? "twice" : `${n} times`
  return {
    fell: `dsh ended ${times(resume_failures)} in less than ${resume_seconds} seconds after this session came back, so it does not come back again`,
    opening: `dsh ended ${times(opening_failures)} in a row while it was opened`
  }
}

const attemptsBy = (who: Address, to: Address, reminders: number, reasons: ReturnType<typeof crashReasons>): Readonly<Record<Why, ReadonlyArray<string>>> => ({
  undone: [
    `${who} got the message, and its turn ended with this undone`,
    ...Array.from({ length: reminders }, (_, at) => `Reminder ${at + 1}: the same`)
  ],
  unanswered: [`${who} did not do it, and nobody said yet what to do`],
  fell: [reasons.fell],
  opening: [`${reasons.opening}, so it is not opened again for what it had`],
  stopped: [`${to} stopped ${who} while it did this`]
})

/** The record that the owner knows it by. */
const titleFor = Effect.fnUntraced(function*({ kind, subject }: OwedNow) {
  const records = yield* Records
  switch (dutyKinds[kind].subject) {
    case "change":
      return yield* itemTitle((yield* records.find("change", subject))?.value.header.item ?? null)
    case "architecture": {
      const its = yield* records.find("architecture", subject)
      return its === undefined ? undefined : titleOf(its.value)
    }
    case "request": {
      const its = yield* records.find("request", subject)
      return its === undefined ? undefined : requestTitle(its.value)
    }
    case "decision": {
      if (subject.startsWith("product/")) return (yield* textsForOwner).productAsked
      const its = yield* records.find("decision", subject)
      return its === undefined ? undefined : titleOf(its.value)
    }
    case "pending": {
      const its = yield* records.find("pending", idOfPending(subject))
      return its === undefined ? undefined : textOf(its.value)
    }
    default:
      return undefined
  }
})

const roundsOf = Effect.fnUntraced(function*(reading: boolean, change: ChangeName) {
  const { facts } = yield* (yield* Stages).of(change)
  return { directed: directionsTo(facts, reading ? "reviewer" : "writer").length, passed: !reading && passedReview(facts) }
})

/** The owner's chat shows it as it is, so for that one it is in the language of the owner, with no internal name. */
export const passedTo = Effect.fnUntraced(function*(duty: OwedNow, who: Address, to: Address, why: Why) {
  const { duties } = yield* settings
  const reminders = duties.attempts - 1
  const crashes = why === "opening" ? duties.opening_failures : duties.resume_failures
  if (roleOf(to) !== "controller") return { to, owed: `${duty.address} owes ${duty.says}`, attempts: attemptsBy(who, to, reminders, crashReasons(duties))[why] }
  const { duty: nameOf, passedUp, roles } = yield* textsForOwner
  const title = yield* titleFor(duty)
  const row = dutyKinds[duty.kind]
  const rounds = row.direct ? yield* roundsOf(row.reading, ChangeName.make(duty.subject)) : {}
  return {
    to,
    owed: passedUp.owed({ does: nameOf(duty.kind), title: title === undefined ? undefined : shorten(title), ...rounds }),
    attempts: passedUp.attempts[why]({ who: roles[roleOf(who)], reminders, crashes })
  }
})
