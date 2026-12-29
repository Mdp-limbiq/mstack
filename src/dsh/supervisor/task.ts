import { Effect, Schema } from "effect"
import { above, isGone, reportsTo } from "../../core/addresses.ts"
import { idOfPending } from "../../core/pending/now.ts"
import { Address, parseAddress, roleOf } from "../../core/schema/address.ts"
import { dutyKinds, dutyMessageId } from "../../core/schema/duties.ts"
import type { WaitsFor } from "../../core/schema/duties.ts"
import { Uuid } from "../../core/schema/ids.ts"
import { Duties } from "../../core/services/duties.ts"
import type { OwedNow } from "../../core/services/duties.ts"
import { Records } from "../../core/services/records.ts"
import type { NewMessage, ProjectTables, Reads } from "../../core/services/store.ts"
import { defaults } from "../../core/settings.ts"
import { endsIt } from "../../core/stages/facts/directed.ts"
import { passedTo } from "./passed-to.ts"
import type { PassedTo, Why } from "./passed-to.ts"

/** A duty, seen from who has to do something now: who owes it, or the role above when it passed up. */
export interface Task {
  readonly who: Address
  readonly duty: OwedNow
  readonly waits: WaitsFor | null
  readonly passed: boolean
  /** Of the attempts that `who` has. The ones of the role above go on in the same count. */
  readonly used: number
  readonly attempts: number
  /** The id of the message of this attempt. */
  readonly id: Uuid
}

const idOf = ({ given, id, revision }: OwedNow, attempt: number) => dutyMessageId({ duty: id, revision, given, attempt })

export const taskOf = (duty: OwedNow, attempts = defaults.duties.attempts): Task => {
  const { address, attempt, passed_to, waits_for } = duty
  const passed = passed_to !== null
  return {
    who: passed_to ?? address,
    duty,
    // A pending tells the giver once. Other duties give the role above its own turns.
    waits: passed && duty.kind !== "pending" && waits_for !== "limit" ? null : waits_for,
    passed,
    attempts,
    used: attempt % attempts,
    id: idOf(duty, attempt)
  }
}

const isMessage = Schema.is(Uuid)

/** The messages that said it when it began. One from before the duty held announced another one, that is over. */
const announced = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, { address, kind, since, subject }: OwedNow) {
  // A question is the message that announces that it has to be answered, and an answer the one that has to be shown
  if (isMessage(subject)) return [subject]
  // Its waking message has the id of the attempt. A quiet copy to oneself or before the hour is not an attempt.
  if (dutyKinds[kind].byAttempt) return []
  const kinds = dutyKinds[kind].announced_by.filter((one) => one !== "duty")
  if (kinds.length === 0) return []
  const events = yield* reads.rows("event", { subject, kind: { in: kinds } })
  const messages = events.flatMap(({ at, data }) => at < since ? [] : [(data as { readonly message: Uuid }).message])
  return (yield* reads.rows("outbox", { address, message: { in: messages } })).map(({ message }) => message)
})

/** The messages that say this attempt. Before the first one, those that announced the duty do too. */
export const saidBy = Effect.fnUntraced(function*(reads: Reads<ProjectTables>, { duty, id, passed }: Task) {
  return !passed && duty.given === 0 && duty.attempt === 0 ? [id, ...yield* announced(reads, duty)] : [id]
})

/** How it is given again. `direct` is of a CTO, and only for who works in a change. */
const againWith = (duty: OwedNow, to: Address, attempt: number) => {
  const role = roleOf(to)
  return dutyKinds[duty.kind].direct && (role === "general-cto" || role === "line-cto" || role === "infrastructure-cto")
    ? `mstack direct ${duty.subject}, or end it with ${endsIt(duty.subject)}`
    : `mstack send ${duty.address} --reply-to ${idOf(duty, attempt)}`
}

/** That `by` left it undone, for the role above. `attempt` is the one that its message has. */
export const escalated = (
  duty: OwedNow,
  { attempt, attempts, by, owed, to }: PassedTo & { readonly by: Address; readonly attempt: number }
): NewMessage => {
  const parts = parseAddress(duty.address)
  return {
    kind: "duty.escalated",
    id: idOf(duty, attempt),
    from: "supervisor",
    to,
    subject: duty.subject,
    ...("change" in parts ? { change: parts.change } : {}),
    body: { owed, by, attempts: [...attempts], again: againWith(duty, to, attempt) }
  }
}

/** What says it now to who has it. */
export const messageOf = Effect.fnUntraced(function*({ duty, passed, who }: Task) {
  if (!passed) return yield* (yield* Duties).message(duty)
  return escalated(duty, { ...yield* passedTo(duty, duty.address, who, "unanswered"), by: duty.address, attempt: duty.attempt })
})

const generalCto = Address.make("general-cto")

export { above }

/** What passes to the general CTO, because the role above that had it left before it said anything. Undefined while it is there. */
export const leftBehind = Effect.fnUntraced(function*({ duty, passed, who }: Task) {
  if (!passed || duty.kind === "pending" || !(yield* isGone(who))) return undefined
  return yield* passedTo(duty, who, generalCto, "unanswered")
})

/** What passing it up says. It reads the records, so it is asked before the transaction. */
export const passedUp = Effect.fnUntraced(function*({ duty, who, passed }: Task, why: Why) {
  if (passed && duty.kind === "pending") return undefined
  const record = dutyKinds[duty.kind].above === "giver"
    ? yield* (yield* Records).find("pending", idOfPending(duty.subject))
    : undefined
  const giver = record === undefined ? undefined : yield* reportsTo(record.value.header)
  const to = giver ?? (yield* above(who))
  return to === undefined ? undefined : yield* passedTo(duty, who, to, why)
})

/** The CTO that settles a flag of an address. Undefined for the general one, that settles the ones of the owner's chat. */
export const ctoAbove = Effect.fnUntraced(function*(who: Address) {
  if (who === generalCto) return undefined
  const to = yield* above(who)
  const role = to === undefined ? undefined : roleOf(to)
  return to !== undefined && (role === "line-cto" || role === "infrastructure-cto") ? to : generalCto
})
