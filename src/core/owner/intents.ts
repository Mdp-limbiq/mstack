import { Effect, Option, Result, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { Raise, raiseLimit } from "../accounts/raise-limit.ts"
import type { Call } from "../program/contract.ts"
import { Address, Sender } from "../schema/address.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import type { EventKind } from "../schema/events.ts"
import { canonical } from "../schema/hash.ts"
import { ChangeName, Commit, Text, Uuid } from "../schema/ids.ts"
import { MessageKind } from "../schema/messages.ts"
import { DecisionLogRow, printRecord, readRecord, recordKinds } from "../schema/records/index.ts"
import type { RecordKindName } from "../schema/records/index.ts"
import type { RecordKind } from "../schema/records/record.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord, RecordsError, ValueOf } from "../services/records.ts"
import { Store } from "../services/store.ts"
import type { NewEvent, NewMessage, ProjectStore } from "../services/store.ts"
import { itemOf } from "./marks.ts"

// What the owner says, what is said to them, and what is asked of the product role, crosses from the records to the store, and
// no transaction covers both. So all of it is an intent
// first; then the records are written, in one commit; then the message, the event and the end of the intent go together.
// Whoever finds an intent with no end looks at the records, and goes on from what is there. Two that meet in a record go one
// after the other, whatever each one is of: whoever comes second ends the first one before it judges.

const Kinds = ["request", "decision", "backlog", "notice", "pending", "architecture", "product", "product-ask", "product-round"] as const
type Kind = (typeof Kinds)[number]

const Part = Schema.Struct({
  kind: Schema.Literals(Kinds),
  /** Empty for the kinds that have only one file. */
  id: Schema.String,
  /** The one that was read. 0: it is new. */
  rev: Schema.Int,
  /** The whole record, as it has to be. */
  text: Schema.String
})

const Message = Schema.Struct({
  /** Of one that a duty would send too: the two are one message. */
  id: Schema.optionalKey(Uuid),
  kind: MessageKind,
  from: Sender,
  to: Address,
  copy_to: Schema.optionalKey(Address),
  change: Schema.optionalKey(ChangeName),
  subject: Text,
  body: Schema.Json
})

/** All that finishing it needs. */
const Plan = Schema.Struct({
  by: Text,
  /** The subject of the commit. */
  says: Text,
  /** The first one is the one that the owner spoke of, and says whether it was written. */
  records: Schema.NonEmptyArray(Part),
  log: Schema.Array(DecisionLogRow),
  /** What was looked at and is not written: with a change in one of these kinds since that commit, nothing of it is. */
  read: Schema.optionalKey(Schema.Struct({ commit: Commit, kinds: Schema.Array(Schema.Literals(Object.keys(recordKinds) as ReadonlyArray<RecordKindName>)) })),
  message: Schema.NullOr(Message),
  /** The ones after the first. */
  more: Schema.optionalKey(Schema.Array(Message)),
  event: Schema.NullOr(Schema.Struct({ actor: Text, kind: Schema.String, subject: Text, data: Schema.Json })),
  /** The item leaves the inbox of the controller. */
  closes: Schema.NullOr(Text),
  /** What a key may spend each month, by the option that the owner chose. */
  limit: Schema.optionalKey(Raise),
  /** It is over, and nothing of it was written. */
  undone: Schema.optionalKey(Schema.Literal(true))
})
type Plan = typeof Plan.Type

export interface NewPlan {
  readonly by: string
  readonly says: string
  readonly records: readonly [NewRecord, ...Array<NewRecord>]
  readonly log?: ReadonlyArray<DecisionLogRow>
  readonly read?: Plan["read"]
  /** One, or as many as there are to tell. */
  readonly message?: NewMessage | ReadonlyArray<NewMessage>
  readonly event?: NewEvent
  readonly closes?: string
  readonly limit?: Plan["limit"]
}

const kindOf = (kind: Kind) => recordKinds[kind] as unknown as RecordKind

const partOf = ({ id, kind, rev, value }: NewRecord) =>
  Effect.map(Effect.fromResult(printRecord(kindOf(kind as Kind), value as never)), (text) => ({ kind: kind as Kind, id, rev, text }))

const planOf = Effect.fnUntraced(function*(plan: NewPlan) {
  const [first, ...rest] = plan.records
  const [message, ...more] = [plan.message ?? []].flat() as ReadonlyArray<NewMessage>
  return {
    by: plan.by,
    says: plan.says,
    records: [yield* partOf(first), ...yield* Effect.forEach(rest, partOf)] as const,
    log: plan.log ?? [],
    ...(plan.read === undefined ? {} : { read: plan.read }),
    message: (message ?? null) as Plan["message"],
    ...(more.length === 0 ? {} : { more: more as NonNullable<Plan["more"]> }),
    event: (plan.event ?? null) as Plan["event"],
    closes: plan.closes ?? null,
    ...(plan.limit === undefined ? {} : { limit: plan.limit })
  } satisfies Plan
})

/** What a record says, less the number that each write gives it. */
const content = (value: ValueOf<Kind>) =>
  canonical({
    header: { ...value.header, rev: 0 },
    before: value.before.trim(),
    sections: value.sections.map(({ heading, text }) => [heading.trim(), text.trim()])
  })

type Found = "not yet" | "written" | "another"

/** Whether our record is in the branch. */
const look = Effect.fnUntraced(function*({ id, kind, rev, text }: Plan["records"][number]) {
  const found: KeptRecord<Kind> | undefined = yield* (yield* Records).find(kind, id)
  const now = found?.value.header.rev ?? 0
  if (now === rev) return "not yet" satisfies Found as Found
  const ours = (yield* Effect.fromResult(readRecord(kindOf(kind), text))) as unknown as ValueOf<Kind>
  if (found === undefined) return "another" as Found
  const answers = (value: ValueOf<Kind>) => "answer" in value.header ? value.header.answer : null
  // The answer of the owner is written once, whatever changed in the record after it
  const sameAnswer = kind === "decision" && answers(ours) !== null && canonical(answers(ours)) === canonical(answers(found.value))
  return ((now === rev + 1 && content(ours) === content(found.value)) || sameAnswer ? "written" : "another") as Found
})

const write = (plan: Plan) =>
  Effect.gen(function*() {
    const records = yield* Effect.forEach(plan.records, ({ id, kind, rev, text }) =>
      Effect.map(Effect.fromResult(readRecord(kindOf(kind), text)), (value) => ({ kind, id, rev, value }) as unknown as NewRecord))
    yield* (yield* Records).write({ records, log: plan.log, message: plan.says, by: plan.by, ...(plan.read === undefined ? {} : { read: plan.read }) })
  })

/** `false` when somebody changed the record first: then nothing of it was done. */
const writeIfMissing = Effect.fnUntraced(function*(plan: Plan) {
  const first = plan.records[0]
  const before = yield* look(first)
  if (before !== "not yet") return before === "written"
  return yield* write(plan).pipe(
    Effect.as(true),
    Effect.catchIf(
      (error) => error._tag === "Refused" && error.rule === "other-rev",
      () => Effect.map(look(first), (now) => now === "written")
    )
  )
})

/** Ends one that wrote nothing. True: somebody else had carried it to its end already. */
const close = (id: Uuid) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      Effect.gen(function*() {
        const row = yield* tx.row("intent", { id })
        if (row === undefined) return false
        if (row.done_at !== null) return !isUndone(row)
        yield* tx.update("intent", { id }, { data: { ...(row.data as Schema.JsonObject), undone: true } })
        yield* tx.settle(id)
        return false
      })
    ))

const messagesOf = ({ message, more = [] }: Plan) => (message === null ? [] : [message, ...more]).map((one) => one as NewMessage)

/** The end of an intent whose records are written. Whoever comes second finds it closed, and sends nothing. */
const complete = Effect.fnUntraced(function*(id: Uuid, plan: Plan, kept: ReturnType<NonNullable<Call["kept"]>>) {
  const store = yield* Store
  if (plan.limit !== undefined && (yield* store.row("intent", { id, done_at: null })) !== undefined) {
    // The owner took that key out of the file since they were asked, so nobody spends with it
    yield* raiseLimit(plan.limit).pipe(Effect.catchIf((error) => error._tag === "Refused" && error.rule === "not-a-key", () => Effect.void))
  }
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("intent", { id, done_at: null })) === undefined) return
      for (const message of messagesOf(plan)) yield* tx.send(message)
      // One that comes back with the same evidence has the mark that the chat already said it saw
      if (plan.message?.kind === "request.done") yield* tx.remove("shown", { item: itemOf("request", plan.message.subject) })
      if (plan.event !== null) yield* tx.event(plan.event as NewEvent<EventKind>)
      if (plan.closes !== null) {
        yield* tx.update(
          "inbox",
          {
            address: Address.make("controller"),
            subject: plan.closes as never,
            // What was asked of the product role may have the id of a request
            kind: plan.records[0].kind === "product-ask" ? "product.answered" : { not: "product.answered" },
            state: { in: ["waiting", "given"] }
          },
          { state: "done" }
        )
      }
      yield* tx.settle(id)
      if (kept !== undefined) yield* tx.keepCall(kept)
    })
  )
})

const decoded = ({ data }: IntentRow) => Option.getOrUndefined(Schema.decodeUnknownOption(Plan)(data))
const isUndone = (row: IntentRow) => decoded(row)?.undone === true

const readPlan = (row: IntentRow) =>
  Schema.decodeUnknownEffect(Plan)(row.data).pipe(
    Effect.mapError((error) => new Unavailable({ needs: `the intent ${row.id}`, says: error.message }))
  )

/** A request as each intent wrote it, the newest first. */
export const requestsOf = Effect.fnUntraced(function*(id: string) {
  // The intent of a new draft has the name with no number: see `draftNew`
  const subject = { in: [id, id.replace(/-\d+$/, "")] }
  const rows = yield* (yield* Store).rows("intent", { kind: "request", subject }, { order: ["-at"] })
  return rows.flatMap((row) => {
    const plan = decoded(row)
    const part = plan?.records[0]
    if (plan?.undone === true || part?.kind !== "request" || part.id !== id) return []
    const read = readRecord(recordKinds.request, part.text)
    return Result.isSuccess(read) ? [{ at: row.at, request: read.success }] : []
  })
})

/** For the recovery of the supervisor, and for whoever speaks next of the same thing. `false`: it was too late. */
export const finishIntent = Effect.fnUntraced(function*(row: IntentRow) {
  const plan = yield* readPlan(row)
  const written = yield* writeIfMissing(plan)
  yield* written ? complete(row.id, plan, undefined) : close(row.id)
  return written
})

// ---------------------------------------------------------------- two that meet

/** What an intent writes, and the kinds that it only looked at. */
interface Reach {
  readonly records: ReadonlyArray<{ readonly kind: string; readonly id: string }>
  readonly read?: { readonly kinds: ReadonlyArray<string> } | undefined
}

const looksAt = ({ read }: Reach, { records }: Reach) => records.some(({ kind }) => read?.kinds.includes(kind) === true)

/** One of them would be judged on what the other one has not written yet, or would find its records moved. */
const doMeet = (one: Reach, other: Reach) =>
  looksAt(one, other) || looksAt(other, one) || one.records.some(({ id, kind }) => other.records.some((its) => its.kind === kind && its.id === id))

/** The ones that nobody ended and that meet with this, the oldest first. */
const meeting = (reads: Pick<ProjectStore, "rows">, reach: Reach) =>
  Effect.map(reads.rows("intent", { kind: { in: ["request", "answer", "product"] }, done_at: null }, { order: ["at"] }), (open) =>
    open.filter((row) => {
      const its = decoded(row)
      return its !== undefined && doMeet(its, reach)
    }))

/** One that a rule refuses is over, as when its own program gets the refusal. It is not of whoever ends it. */
export const finishOther = (row: IntentRow) =>
  finishIntent(row).pipe(Effect.catchIf((error) => error._tag === "Refused", () => Effect.as(close(row.id), false)))

/** For whoever writes a record with no intent: what has to be ended first, with `finishOther`. */
export const leftWith = (record: Reach["records"][number]) => Effect.flatMap(Store, (store) => meeting(store, { records: [record] }))

/** What a program found when it looked: it has to be done, or it is as was asked and there is nothing to do. */
export type Judged = { readonly _tag: "Do"; readonly plan: NewPlan } | { readonly _tag: "AlreadySo" }
export const alreadySo: Judged = { _tag: "AlreadySo" }
export const toDo = (plan: NewPlan): Judged => ({ _tag: "Do", plan })

const tries = 5

/**
 * Judges, writes the intent and carries it to its end. `judge` reads the records again each time, because somebody may have
 * written one of them meanwhile. `answer` is read after the records are written, so it has them.
 */
export const carryOut = Effect.fnUntraced(function*<A, E1, R1, E2, R2>(
  call: Call,
  of: { readonly kind: "request" | "answer" | "product"; readonly subject: string },
  judge: Effect.Effect<Judged, E1, R1>,
  answer: Effect.Effect<A, E2, R2>
) {
  const store = yield* Store
  // One that a program left when it died, of this same call too
  for (const row of yield* store.rows("intent", { kind: of.kind, subject: of.subject, done_at: null }, { order: ["at"] })) {
    yield* finishOther(row)
  }
  for (let failed = 0; failed < tries;) {
    const judged = yield* judge
    if (judged._tag === "AlreadySo") return yield* answer
    const plan = yield* planOf(judged.plan)
    const id = Uuid.make(randomUUID())
    const others = yield* store.transaction((tx) =>
      Effect.gen(function*() {
        const same = yield* tx.rows("intent", { kind: of.kind, subject: of.subject, done_at: null }, { order: ["at"] })
        const open = [...same, ...(yield* meeting(tx, plan)).filter((one) => !same.some(({ id }) => id === one.id))]
        if (open.length === 0) yield* tx.intend({ id, kind: of.kind, subject: of.subject, data: plan as unknown as Schema.Json })
        return open
      })
    )
    if (others.length > 0) {
      // Two at once, or one that died. Both end the first one, and only one of them sends its message. What this one
      // judged is of before that. Each one that ends is a call that was done, so it is no failure of this one
      for (const other of others) yield* finishOther(other)
      continue
    }
    // What moved before this intent was there is not ours, even when it says the same
    const isOurs = (yield* look(plan.records[0])) === "not yet"
    const written = isOurs && (yield* writeIfMissing(plan).pipe(
      // A rule said no, so nothing was written. Any other failure says nothing, and leaves the intent
      Effect.tapError((error) => error._tag === "Refused" ? close(id) : Effect.void)
    ))
    if (written) {
      const output = yield* answer
      yield* complete(id, plan, call.kept?.(output))
      return output
    }
    // Whoever met with it carried it to its end, and more may have come after it. To judge again would do it twice
    if (yield* close(id)) return yield* answer
    failed += 1
  }
  return yield* new Refused({
    rule: "other-rev",
    says: `Somebody writes \`${of.subject}\` all the time`,
    satisfy: "Look at it again with `mstack record get`, and repeat this"
  })
})

export type { RecordsError }
