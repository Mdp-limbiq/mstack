import { Effect } from "effect"
import { keyNamed } from "../accounts/monthly.ts"
import type { Call } from "../program/contract.ts"
import { readOpened } from "../records/machine-files.ts"
import { Address } from "../schema/address.ts"
import { Unavailable } from "../schema/errors.ts"
import type { DatedId } from "../schema/ids.ts"
import type { Decision, DecisionAnswer } from "../schema/records/decision.ts"
import { decisionRecord, keyLimitOf, releasing } from "../schema/records/decision.ts"
import { answerRelease } from "../releases/close.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { asWritten, forMessage, nowTime, refuse, refuseKeys, requireShown } from "./check-text.ts"
import { alreadySo, carryOut, toDo } from "./intents.ts"
import type { NewPlan } from "./intents.ts"
import { refuseIfNotYours } from "./yours.ts"

const controller = Address.make("controller")
const generalCto = Address.make("general-cto")

/** The supervisor asks about the limit of a key, and what it asked is applied by the general CTO. */
const askerOf = ({ asked_by }: Decision): Address => asked_by === "supervisor" || asked_by === "not recorded" ? generalCto : asked_by

export interface GivenAnswer {
  readonly decision: DatedId
  readonly option: string
  readonly words: string
}

/** The owner's words go to the record and to who asked, exactly as they were written. `answer`: what the program says. */
export const answerDecision = Effect.fnUntraced(function*<A, E, R>(given: GivenAnswer, call: Call, answer: Effect.Effect<A, E, R>) {
  yield* refuseIfNotYours(call.caller)
  const { decision: id, option: key } = given
  const words = asWritten(given.words)
  if (words.trim() === "") {
    return yield* refuse("empty-words", "There are no words of the owner", "Give on standard input exactly what the owner wrote")
  }
  yield* refuseKeys(words)
  const records = yield* Records
  const store = yield* Store

  const judge = Effect.gen(function*() {
    const found = yield* records.find("decision", id)
    if (found === undefined || found.value.header.state === "withdrawn") {
      return yield* refuse(
        "no-such-decision",
        found === undefined ? `There is no decision \`${id}\`` : `The decision \`${id}\` was withdrawn`,
        "Look at the ones that wait with `mstack inbox`"
      )
    }
    const { header } = found.value
    if (header.answer !== null) {
      if (header.answer.key === key && header.answer.words === words) return alreadySo
      return yield* refuse(
        "already-answered",
        `The owner answered \`${id}\` with ${header.answer.key}`,
        "If the owner changed it, tell the general CTO with `mstack send general-cto`: it is a new decision, that replaces this one"
      )
    }
    if (header.release !== undefined && key === releasing) {
      return yield* refuse(
        "no-such-option",
        `The option \`A\` of \`${id}\` approves a release`,
        `Use \`mstack release approve ${header.release}\` with the owner's words`
      )
    }
    const options = header.options === "not recorded" ? [] : header.options
    yield* requireShown(found)
    const chosen = options.find((one) => one.key === key)
    const ofKey = options.flatMap((one) => keyLimitOf(one)?.account ?? [])[0]
    if (key === "other" && ofKey !== undefined) {
      // Nobody of the team can write another amount, so the owner would wait for something that is not coming
      return yield* refuse(
        "no-such-option",
        `\`${id}\` asks for the limit of ${ofKey}, and another amount is not an answer to it`,
        `Give the amount with \`mstack account limit ${ofKey} <usd>\`, with the owner's words on standard input: it changes at once, and nobody has to answer this any more. ` +
          "If they did not say an amount, ask them which option it is"
      )
    }
    if (chosen === undefined && key !== "other") {
      return yield* refuse(
        "no-such-option",
        `\`${id}\` has no option \`${key}\``,
        `Give one of: ${options.map((one) => one.key).join(", ")}, or \`other\``
      )
    }
    const limit = chosen === undefined ? undefined : keyLimitOf(chosen)
    let raise: NewPlan["limit"]
    if (limit !== undefined) {
      // The words would be kept, and there would be no limit to change
      const { monthly_usd } = yield* keyNamed((yield* readOpened).accounts.accounts, limit.account).pipe(
        Effect.mapError(({ says }) => new Unavailable({ needs: "the monthly limit of a key", says }))
      )
      if (monthly_usd > limit.monthly_usd) {
        return yield* refuse(
          "no-such-option",
          `The owner set the limit of ${limit.account} at USD ${monthly_usd} a month after this was asked, and the option ${key} would lower it to ${limit.monthly_usd}`,
          `There is nothing to answer. If the owner wants the lower one, \`mstack account limit ${limit.account} ${limit.monthly_usd}\`, with their words on standard input`
        )
      }
      raise = { ...limit, before: monthly_usd }
    }

    const at = yield* nowTime
    const its = { key: key as DecisionAnswer["key"], at, words }
    const to = askerOf(header)
    const path = decisionRecord.path(id)
    return toDo({
      by: controller,
      says: `Answer ${id}: ${key}`,
      records: [{
        kind: "decision",
        id,
        rev: header.rev,
        value: { ...found.value, header: { ...header, state: "answered", answer: its } }
      }],
      log: [{
        at,
        actor: controller,
        subject: id,
        decision: chosen === undefined ? words : `${key}: ${chosen.text}`,
        why: "The owner answered it",
        evidence: path
      }],
      message: {
        kind: "decision.answered",
        from: controller,
        to,
        ...(to === generalCto ? {} : { copy_to: generalCto }),
        subject: id,
        body: { option: its.key, words: forMessage(words, path) }
      },
      closes: id,
      ...(raise === undefined ? {} : { limit: raise })
    })
  })
  const release = (yield* records.find("decision", id))?.value.header.release
  if (release !== undefined) {
    const judged = yield* judge
    if (judged._tag === "Do") yield* answerRelease(release, { key: key as DecisionAnswer["key"], words })
    const output = yield* answer
    const row = call.kept?.(output)
    if (row !== undefined) yield* store.transaction((tx) => tx.keepCall(row))
    return output
  }
  return yield* carryOut(call, { kind: "answer", subject: id }, judge, answer)
})
