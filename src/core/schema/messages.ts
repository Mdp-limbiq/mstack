import { Schema, SchemaGetter } from "effect"
import { printYaml } from "./codec.ts"
import { roleOf } from "./address.ts"
import type { Address, Sender } from "./address.ts"
import { infraFacts } from "./infra-events.ts"
import { ChangeName, Commit, DatedId, ItemId, MilestoneId, Positive, roles, Subject, Suite, teamRoles, Text, Time, Uuid } from "./ids.ts"
import type { Role } from "./ids.ts"
import { DecisionAnswer } from "./records/decision.ts"
import { NoticeKind } from "./records/notice.ts"
import { PendingAbout } from "./records/pending.ts"
import { ProductFor } from "./records/product-ask.ts"
import { KeptFinding } from "./records/review.ts"

// Every kind of message: who sends it, who gets it, whether it wakes, and what its body holds.

/** `stops` ends the session's work, and `enters` goes into the turn that is running. */
export const Wakes = Schema.Literals(["yes", "no", "stops", "enters"])
export type Wakes = typeof Wakes.Type

const Lines = Schema.Array(Text)
const NonEmptyLines = Schema.NonEmptyArray(Text)

/** An open change that touches the same files. */
const Overlap = Schema.Struct({ change: ChangeName, files: Lines })
/** What of a failed run is shown: the last 40 lines, and where the whole log is. */
const FailedRun = Schema.Struct({ tail: Schema.String, log: Text })
/** One text and nothing else. On the board it is written as it is. */
const JustText = Schema.Struct({ text: Text })

/** Whether the body of a kind is one text and nothing else. */
export const isJustText = (name: MessageKind): boolean => messageKinds[name].body === JustText

type From = Role | "supervisor"

interface Kind<B extends Schema.Codec<unknown, unknown>> {
  readonly from: ReadonlyArray<From>
  readonly to: ReadonlyArray<Role>
  /** Whether a copy goes to somebody else. A copy never wakes. */
  readonly copy: boolean
  readonly wakes: (body: B["Type"], to: Address) => Wakes
  readonly body: B
}

const kind = <B extends Schema.Codec<unknown, unknown>>(
  from: ReadonlyArray<From>,
  to: ReadonlyArray<Role>,
  body: B,
  more: { readonly copy?: boolean; readonly wakes?: (body: B["Type"], to: Address) => Wakes } = {}
): Kind<B> => ({ from, to, copy: more.copy ?? false, wakes: more.wakes ?? (() => "yes"), body })

const productCtos = ["general-cto", "line-cto"] as const
const ctos = [...productCtos, "infrastructure-cto"] as const
/** Who can write a change, and so may call `submit` or `check`. */
const writing = [...ctos, "writer", "documenter"] as const
const askers = [...ctos, "architect", "product"] as const
/** Who asks something of the product role. */
const askProduct = [...productCtos, "architect"] as const
const isCto = (address: Address): boolean => (ctos as ReadonlyArray<Role>).includes(roleOf(address))

/** What the writer said. One of before 2026-12-24 is a form, and it is read as its text. */
const Report = Schema.Union([
  Schema.String,
  Schema.Record(Schema.String, Schema.Unknown).pipe(
    Schema.decodeTo(Schema.String, { decode: SchemaGetter.transform(printYaml), encode: SchemaGetter.forbidden(() => "a report is written as one text") })
  )
])
/** What a change asks for. */
const asked = { goal: Text, left_out: Schema.optionalKey(Text), proof: Schema.optionalKey(Text) }
/** What a CTO said when it gave a review again. */
const givenAgain = { directed: Schema.optionalKey(Text) }

/** `event` is what `infrastructure/state.md` names in `answered`. */
const ofInfrastructure = <F extends Schema.Struct.Fields>(facts: F, more: { readonly from?: ReadonlyArray<From>; readonly copy?: boolean } = {}) =>
  kind(more.from ?? ["supervisor"], ["infrastructure-cto"], Schema.Struct({ event: Uuid, ...facts }) as unknown as Schema.Codec<{ readonly event: Uuid } & Schema.Struct<F>["Type"], unknown>, { copy: more.copy ?? false })
/** The general CTO is told of it too, and is not woken. */
const andCopy = { copy: true }

/** Each program announces what it did after its own checks. */
export const programNotices = {
  "change.assigned": kind(
    [...ctos, "supervisor"],
    ["writer"],
    Schema.Struct({ ...asked, workspace: Text, overlaps: Schema.Array(Overlap) }),
    { copy: true }
  ),
  /** Its record says something else now. The writer has the text of before. */
  "change.amended": kind(ctos, writing, Schema.Struct(asked)),
  "checks.passed": kind(["supervisor"], [...writing, "reviewer"], Schema.Struct({ commit: Commit, suite: Suite, line: Text })),
  "checks.failed": kind(["supervisor"], [...writing, "reviewer"], Schema.Struct({ commit: Commit, suite: Suite, ...FailedRun.fields })),
  "review.requested": kind(
    writing,
    ["reviewer"],
    Schema.Struct({ commit: Commit, round: Positive, report: Report, ...givenAgain }),
    { copy: true }
  ),
  "review.failed": kind(
    ["reviewer"],
    writing,
    Schema.Struct({ findings: Schema.NonEmptyArray(KeptFinding), checks: Schema.NullOr(FailedRun) }),
    { copy: true }
  ),
  "change.directed": kind([...ctos, "supervisor"], writing, JustText),
  /** Only messages already in flight from 2.0.3 carry decides and enough, or several answers. */
  "research.asked": kind(askers, ["researcher"], Schema.Struct({ question: Text, decides: Schema.optionalKey(Text), known: Schema.String, enough: Schema.optionalKey(Text) })),
  "research.answered": kind(
    ["supervisor"],
    askers,
    Schema.Struct({ answers: Schema.NonEmptyArray(Schema.Struct({ research: DatedId, question: Text, answer: Text })) })
  ),
  "merge.conflict": kind(["supervisor"], writing, Schema.Struct({ files: NonEmptyLines, meets: Schema.NullOr(ChangeName) }), { copy: true }),
  "merge.failed": kind(["supervisor"], writing, Schema.Struct({ base: Commit, ...FailedRun.fields }), { copy: true }),
  "change.merged": kind(
    ["supervisor"],
    ctos,
    Schema.Struct({ commit: Commit, ready: Schema.Array(ItemId), overlaps: Schema.Array(Overlap) }),
    { wakes: ({ ready }) => (ready.length > 0 ? "yes" : "no") }
  ),
  // A CTO that writes a change itself has other work: it is told, and its session goes on.
  "change.abandoned": kind(ctos, [...writing, "reviewer"], JustText, { wakes: (_, to) => (isCto(to) ? "yes" : "stops") }),
  "request.confirmed": kind(["controller"], ["general-cto"], JustText),
  "request.done": kind(["general-cto"], ["controller"], Schema.Struct({ evidence: Lines })),
  "request.returned": kind(["controller"], ["general-cto"], JustText),
  "decision.asked": kind([...ctos, "supervisor"], ["controller"], Schema.Struct({ decision: DatedId })),
  "decision.answered": kind(["controller"], ctos, Schema.Struct({ option: DecisionAnswer.fields.key, words: Text, note: Schema.optionalKey(Text) }), { copy: true }),
  notice: kind([...ctos, "supervisor"], ["controller"], Schema.Struct({ notice: DatedId, kind: NoticeKind }), {
    wakes: (body) => (body.kind === "notice" ? "no" : "yes")
  }),
  flag: kind(["supervisor"], ctos, Schema.Struct({ flag: Uuid, text: Text })),
  "trigger.near": ofInfrastructure(infraFacts["trigger.near"]),
  "credential.due": ofInfrastructure(infraFacts["credential.due"]),
  "deploy.finished": ofInfrastructure(infraFacts["deploy.finished"]),
  "deploy.failed": ofInfrastructure(infraFacts["deploy.failed"], andCopy),
  "leak.detected": ofInfrastructure(infraFacts["leak.detected"], andCopy),
  "provider.notice": ofInfrastructure(infraFacts["provider.notice"]),
  "spend.over": ofInfrastructure(infraFacts["spend.over"], andCopy),
  "restore.due": ofInfrastructure(infraFacts["restore.due"]),
  "goal.changed": ofInfrastructure(infraFacts["goal.changed"], { from: ["general-cto", "controller"] }),
  duty: kind(["supervisor"], teamRoles, JustText),
  "duty.escalated": kind(
    ["supervisor"],
    ["controller", ...askers],
    Schema.Struct({ owed: Text, by: Text, attempts: Lines, again: Text })
  ),
  "product.asked": kind(
    askProduct,
    ["product"],
    Schema.Struct({
      for: ProductFor,
      what: Text,
      /** Only in messages from older projects. */
      round: Schema.optionalKey(Positive),
      request: Schema.optionalKey(DatedId),
      milestone: Schema.optionalKey(MilestoneId)
    })
  ),
  /** With `dropped`, nobody waits for its answer any more. */
  "product.replied": kind(
    ["controller"],
    ["product"],
    Schema.Union([Schema.Struct({ round: Schema.optionalKey(Positive), words: Text }), Schema.Struct({ dropped: Text })]),
    { wakes: (body) => ("dropped" in body ? "stops" : "yes") }
  ),
  "product.answered": kind(
    ["product"],
    ["controller", ...askProduct],
    Schema.Union([
      /** A sheet: whoever shows it reads it from its record. */
      Schema.Struct({ ask: DatedId, round: Schema.optionalKey(Positive) }),
      Schema.Struct({ answer: Text })
    ])
  ),
  "product.closed": kind(
    ["controller"],
    ["general-cto"],
    Schema.Struct({
      outcome: Schema.Literals(["closed", "dropped"]),
      words: Schema.NullOr(Text),
      ask: DatedId,
      /** The ones that waited for it. */
      items: Schema.Array(ItemId)
    })
  )
} as const

/** Roles write questions, replies (including notes), stops and pending work. Only the supervisor writes happened. */
export const genericKinds = {
  question: kind(roles, roles, JustText),
  reply: kind(roles, roles, JustText),
  stop: kind([...ctos, "controller"], teamRoles, JustText, { wakes: () => "enters" }),
  happened: kind(
    ["supervisor"],
    roles,
    Schema.Struct({
      what: Subject,
      about: Schema.optionalKey(Subject),
      facts: Schema.Record(Text, Schema.Union([Schema.String, Schema.Finite, Schema.Boolean, Schema.Null])),
      line: Text.pipe(Schema.check(Schema.isPattern(/^.*$/, { expected: "one line" }))),
      quiet: Schema.optionalKey(Schema.Boolean)
    }),
    { wakes: ({ quiet }) => quiet ? "no" : "yes" }
  ),
  pending: kind(
    [...roles, "supervisor"],
    roles,
    Schema.Struct({ pending: DatedId, text: Text, about: Schema.NullOr(PendingAbout), by: Schema.NullOr(Time), quiet: Schema.optionalKey(Schema.Boolean) }),
    { wakes: ({ quiet }) => quiet ? "no" : "yes" }
  )
} as const

export const messageKinds = { ...programNotices, ...genericKinds } as const
export type MessageKinds = typeof messageKinds
export type MessageKind = keyof MessageKinds
export type MessageBody<K extends MessageKind> = MessageKinds[K]["body"]["Type"]

export const messageKindNames = Object.keys(messageKinds) as unknown as readonly [MessageKind, ...Array<MessageKind>]
export const MessageKind = Schema.Literals(messageKindNames)

/** Whether a message of this kind goes from one to the other. Which addresses a role deals with is asked apart. */
export const mayTravel = (name: MessageKind, from: Sender, to: Address): boolean => {
  const { from: senders, to: receivers }: Pick<Kind<never>, "from" | "to"> = messageKinds[name]
  return senders.includes(from === "supervisor" ? "supervisor" : roleOf(from)) && receivers.includes(roleOf(to))
}

/** The board refuses over 10,000. */
export const longestBody = 8000
