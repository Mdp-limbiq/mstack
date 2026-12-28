import { Effect, Schema } from "effect"
import { Address } from "../schema/address.ts"
import { DatedId, Text, Time } from "../schema/ids.ts"
import { decisionRecord, releasing } from "../schema/records/decision.ts"
import type { Decision } from "../schema/records/decision.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { forMessage, nowTime, refuse, requireShown } from "../owner/check-text.ts"
import { isByPage } from "./by-page.ts"
import { headNow } from "./head.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { writeHeld } from "../architectures/write.ts"

// What the owner said of a release, in its record and in the one of its decision, and to who asked.

const controller = Address.make("controller")
const generalCto = Address.make("general-cto")

const Answer = Schema.Struct({
  does: Schema.Literal("answer"),
  key: Schema.String,
  words: Text,
  at: Time
})
type Answer = typeof Answer.Type
const isAnswer = Schema.is(Answer)

/** The same statement in the record, the log and the message, apart from the owner's words. */
export const approvalText = (environment: string) =>
  `The owner approved this release for ${environment}. This version of mstack does not dispatch it.`

const decisionOf = Effect.fnUntraced(function*(release: string) {
  return (yield* (yield* Records).list("decision")).find(({ value }) => value.header.release === release)
})

const write = Effect.fnUntraced(function*(id: DatedId, { at, key, words }: Answer) {
  const records = yield* Records
  yield* writeHeld(Effect.gen(function*() {
    const { value } = yield* records.get("release", id)
    if (value.header.state !== "pending") return undefined
    const isYes = key === releasing
    const result = isYes ? approvalText(value.header.environment) : `It does not go out to ${value.header.environment}`
    const decision = yield* decisionOf(id)
    const answered = decision === undefined || decision.value.header.state !== "asked" ? [] : [{
      kind: "decision" as const,
      id: decision.id,
      rev: decision.value.header.rev,
      value: { ...decision.value, header: { ...decision.value.header, state: "answered", answer: { key: key as NonNullable<Decision["answer"]>["key"], at, words } } satisfies Decision }
    }]
    return {
      records: [
        { kind: "release", id, rev: value.header.rev, value: {
          ...value,
          before: isYes ? `${value.before.trimEnd()}\n\n${result}\n` : value.before,
          header: { ...value.header, ...(isYes ? { state: "approved", approved_at: at, approved_by: "owner", words } : { state: "refused", approved_at: null }) }
        } },
        ...answered
      ],
      log: [{
        at,
        actor: controller,
        subject: id,
        decision: result,
        why: words,
        evidence: decision === undefined ? id : decisionRecord.path(decision.id)
      }],
      message: `${isYes ? "Approve" : "Refuse"} the release ${id}`,
      by: controller
    }
  }), ["release"])
})

/** The message, once, and the end of the intent. */
const settle = Effect.fnUntraced(function*(row: Pick<IntentRow, "id">, id: DatedId, { key, words }: Answer, environment: string) {
  const decision = yield* decisionOf(id)
  const note = key === releasing ? approvalText(environment) : undefined
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("intent", { id: row.id, done_at: null })) !== undefined) {
        if (decision !== undefined) {
          const { asked_by } = decision.value.header
          const to = asked_by === "supervisor" || asked_by === "not recorded" ? generalCto : asked_by
          const subject = decision.id as DatedId
          yield* tx.send({
            kind: "decision.answered",
            from: controller,
            to,
            ...(to === generalCto ? {} : { copy_to: generalCto }),
            subject,
            body: {
              option: key as NonNullable<Decision["answer"]>["key"],
              words: forMessage(words, decisionRecord.path(subject), note?.length),
              ...(note === undefined ? {} : { note })
            }
          })
          yield* tx.update("inbox", { address: controller, subject, state: { in: ["waiting", "given"] } }, { state: "done" })
        }
        yield* tx.settle(row.id)
      }
    })
  )
})

const isWritten = Effect.fnUntraced(function*(id: string, { at, key }: Answer) {
  const header = (yield* (yield* Records).find("release", id))?.value.header
  return key === releasing
    ? header?.approved_at === at
    : header?.state === "refused" && (yield* decisionOf(id))?.value.header.answer?.at === at
})

/** Writes what he said, once. When the release waits for nothing any more, it changes nothing. Gives its state. */
export const answerRelease = Effect.fnUntraced(function*(id: DatedId, given: Pick<Answer, "key" | "words">) {
  const records = yield* Records
  const store = yield* Store
  const { header } = (yield* records.get("release", id)).value
  if (header.state === "pending") {
    const answer: Answer = { does: "answer", ...given, at: yield* nowTime }
    const intent = yield* store.transaction((tx) => tx.intend({ kind: "release", subject: id, data: answer }))
    yield* write(id, answer).pipe(
      Effect.tapError((error) => error._tag === "Refused" ? store.transaction((tx) => tx.settle(intent)) : Effect.void)
    )
    // Another one came first: its message is the one that counts
    if (yield* isWritten(id, answer)) yield* settle({ id: intent }, id, answer, header.environment)
    else yield* store.transaction((tx) => tx.settle(intent))
  }
  return (yield* records.get("release", id)).value.header
})

export const approveRelease = Effect.fnUntraced(function*(id: DatedId, words: string) {
  const header = (yield* (yield* Records).find("release", id))?.value.header
  if (header?.state === "pending") {
    const decision = yield* decisionOf(id)
    if (decision?.value.header.state === "asked" && !isByPage(decision.value) && (yield* headNow) === header.shown) {
      yield* requireShown(decision)
      return yield* answerRelease(id, { key: releasing, words })
    }
  } else if (header?.approved_at && header.state !== "refused" && header.state !== "expired") return header
  return yield* refuse("release-expired", `The release \`${id}\` is not open for approval here or its head moved`, "Check the pending release with `mstack inbox`")
})

/** For the recovery: what he said is written, if a cut left it out, and then it is told. */
export const finishAnswer = Effect.fnUntraced(function*(row: IntentRow) {
  const { data, subject } = row
  if (!isAnswer(data)) return false
  const store = yield* Store
  if ((yield* store.row("intent", { id: row.id, done_at: null })) === undefined) return true
  const id = DatedId.make(subject)
  const header = (yield* (yield* Records).find("release", id))?.value.header
  // A head check is only for a yes still to be written. An answer already written must be delivered.
  if (header?.state === "pending" && (data.key !== releasing || (yield* headNow) === header.shown)) {
    yield* write(id, data)
  }
  if (header !== undefined && (yield* isWritten(id, data))) yield* settle(row, id, data, header.environment)
  else yield* store.transaction((tx) => tx.settle(row.id))
  return true
})
