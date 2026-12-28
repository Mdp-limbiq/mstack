import { Result, Schema } from "effect"
import { Address } from "./address.ts"
import { canonical, sha256, uuidV5 } from "./hash.ts"
import { BatchId, Commit, DatedId, Positive, Sha256, Slug, Text, Time, TreeKey, Uuid } from "./ids.ts"
import { InfraEventKind, infraEventKinds } from "./infra-events.ts"
import type { MessageKind } from "./messages.ts"
import { ProductFor } from "./records/product-ask.ts"

// What each duty is made of. Which ones hold now is a query of src/core/duties.

/** 1 goes first. The order of what has to wait for a place. */
export const priorities = {
  ownerWaits: 1,
  merge: 2,
  review: 3,
  repair: 4,
  fullChecks: 5,
  newWork: 6
} as const
export const PriorityClass = Schema.Literals([1, 2, 3, 4, 5, 6])
export type PriorityClass = typeof PriorityClass.Type

export const WaitsFor = Schema.Literals(["memory", "check slot", "account", "owner", "check", "reply", "cto", "limit"])
export type WaitsFor = typeof WaitsFor.Type

/** Who owes it. `cto` is the CTO of the change or of the line, and `asker` who asked. */
export type OwedBy = "holder" | "writer" | "reviewer" | "cto" | "asker" | "asked" | "researcher" | "architect" | "general-cto" | "infrastructure-cto" | "documenter" | "operator" | "controller" | "product"

type DutySubject = "change" | "architecture" | "request" | "decision" | "message" | "pending"
  | "project" | "runbook" | "research" | "product-ask" | "inbox" | "event" | "flag"

interface Rules {
  /** Only the id of an attempt says this duty. A quiet copy of the same kind never does. */
  readonly byAttempt: boolean
  readonly waitsForReply: boolean
  readonly above: "role" | "giver"
  readonly requestState?: "confirmed"
}

interface Duty<F extends Schema.Struct.Fields> extends Rules {
  readonly subject: DutySubject
  readonly owner: { readonly es: string }
  readonly reading: boolean
  readonly direct: boolean
  readonly owed_by: OwedBy
  /** Field order determines the duty revision. A list is a set: its order does not change the revision. */
  readonly facts: Schema.Struct<F>
  readonly announced_by: ReadonlyArray<MessageKind>
  readonly priority: (facts: Schema.Struct<F>["Type"]) => PriorityClass
}

const duty = <const F extends Schema.Struct.Fields>(
  owed_by: OwedBy,
  subject: DutySubject,
  owner: { readonly es: string },
  facts: F,
  announced_by: ReadonlyArray<MessageKind>,
  priority: PriorityClass | ((facts: Schema.Struct<F>["Type"]) => PriorityClass),
  rules: Partial<Rules> = {}
): Duty<F> => ({
  owed_by, subject, owner, facts: Schema.Struct(facts), announced_by,
  priority: typeof priority === "function" ? priority : () => priority,
  reading: owed_by === "reviewer",
  direct: subject === "change" && (owed_by === "writer" || owed_by === "reviewer"),
  byAttempt: false,
  waitsForReply: true,
  above: "role",
  ...rules
})

const { ownerWaits, merge, review, repair, newWork } = priorities

/** How the full checks of the last submission ended. `null`: not yet. */
const FullChecks = Schema.NullOr(Schema.Literals(["passed", "failed"]))

/** What sent a change back to its writer, and the id of that one time. `sentBack` makes it. */
export const SentBack = Schema.Union([
  Schema.Struct({ by: Schema.Literal("checks.failed"), id: TreeKey }),
  Schema.Struct({ by: Schema.Literal("review.failed"), id: Uuid }),
  Schema.Struct({ by: Schema.Literal("change.directed"), id: Time }),
  Schema.Struct({ by: Schema.Literal("merge.conflict"), id: Schema.Union([BatchId, Commit]) }),
  Schema.Struct({ by: Schema.Literal("merge.failed"), id: BatchId })
])
export type SentBack = typeof SentBack.Type

/** A conflict is of the merge queue, with its batch, or of the full checks of a submission, with the base that they met. */
export type SentBackBy =
  | { readonly by: "checks.failed"; readonly tree_key: TreeKey }
  | { readonly by: "review.failed"; readonly review: Uuid }
  | { readonly by: "change.directed"; readonly at: Time }
  | { readonly by: "merge.conflict"; readonly base: Commit }
  | { readonly by: "merge.conflict" | "merge.failed"; readonly batch: BatchId }

/** The only place that says which id it is, so that the message and the duty have the same one. */
export const sentBack = (cause: SentBackBy): SentBack => {
  switch (cause.by) {
    case "checks.failed":
      return { by: cause.by, id: cause.tree_key }
    case "review.failed":
      return { by: cause.by, id: cause.review }
    case "change.directed":
      return { by: cause.by, id: cause.at }
    case "merge.conflict":
      return { by: cause.by, id: "batch" in cause ? cause.batch : cause.base }
    case "merge.failed":
      return { by: cause.by, id: cause.batch }
  }
}

export const dutyKinds = {
  write: duty(
    "writer",
    "change", { es: "Escribirlo" },
    {
      submission: Schema.NullOr(Positive),
      sent_back: Schema.NullOr(SentBack),
      full_checks: FullChecks
    },
    ["change.assigned", "checks.failed", "review.failed", "change.directed", "merge.conflict", "merge.failed"],
    ({ sent_back }) => (sent_back === null ? newWork : repair)
  ),
  review: duty("reviewer", "change", { es: "Revisarlo" }, { submission: Positive, round: Positive, directed_at: Schema.NullOr(Time) }, ["review.requested"], review),
  "resolve-review": duty("cto", "change", { es: "Resolver una revisión detenida" }, { submission: Positive, held_at: Time }, ["duty"], review),
  answer: duty("asked", "message", { es: "Responder una pregunta del equipo" }, { question: Uuid }, ["question"], repair, { waitsForReply: false }),
  pending: duty("holder", "pending", { es: "Resolver un pendiente" }, { rev: Positive }, ["pending"], repair, { waitsForReply: false, above: "giver", byAttempt: true }),
  research: duty("researcher", "research", { es: "Investigar una pregunta" }, { question: Sha256 }, ["research.asked"], newWork),
  /** `sheet`: the ask that the owner closed for it after its route was said. */
  "take-request": duty("general-cto", "request", { es: "Repartir el pedido en partes" }, { rev: Positive, sheet: Schema.NullOr(DatedId) }, ["request.confirmed", "product.closed"], ownerWaits, { requestState: "confirmed" }),
  "apply-answer": duty("asker", "decision", { es: "Aplicar tu respuesta" }, { rev: Positive }, ["decision.answered"], ownerWaits),
  document: duty("documenter", "project", { es: "Poner al día los documentos" }, { merges: Schema.Array(Commit) }, ["duty"], newWork),
  operate: duty("operator", "runbook", { es: "Una tarea de mantenimiento" }, { runbook: Slug, due_at: Time }, ["duty"], newWork),
  /**
   * An event that nobody answered, or the first `infrastructure/state.md`.
   * `full`: a trigger that was near is full now, so it is said again.
   */
  infrastructure: duty(
    "infrastructure-cto",
    "event", { es: "Atender un aviso de infraestructura" },
    { event: Schema.NullOr(Uuid), kind: Schema.NullOr(InfraEventKind), full: Schema.Boolean, rev: Schema.NullOr(Positive) },
    [...infraEventKinds, "duty"],
    ({ kind }) => (kind === "leak.detected" ? ownerWaits : kind === "deploy.failed" ? merge : newWork)
  ),
  flag: duty("cto", "flag", { es: "Resolver un aviso interno" }, { flag: Uuid }, ["flag"], repair),
  show: duty("controller", "inbox", { es: "Mostrarte algo" }, { text: Sha256 }, ["decision.asked", "notice", "request.done", "product.answered"], ownerWaits, { waitsForReply: false }),
  product: duty(
    "product",
    "product-ask", { es: "Pensar el producto" },
    { for: ProductFor, rev: Positive },
    ["product.asked", "product.replied"],
    (facts) => (facts.for === "sheet" ? ownerWaits : newWork)
  )
} as const

/** Messages to put aside as soon as the attempt is over. */
export const attemptMessages: ReadonlyArray<MessageKind> = [
  "duty", ...Object.values(dutyKinds).flatMap((one) => one.byAttempt ? one.announced_by : [])
]

export type DutyKinds = typeof dutyKinds
/** The duties of a role. */
export type DutyKind = keyof DutyKinds
export type DutyFacts<K extends DutyKind> = DutyKinds[K]["facts"]["Type"]
export const dutyKindNames = Object.keys(dutyKinds) as unknown as readonly [DutyKind, ...Array<DutyKind>]
export const DutyKind = Schema.Literals(dutyKindNames)

/** What the supervisor owes itself. It has no revision and no message: it is done, and not given. */
export const SupervisorDuty = Schema.Literals(["check", "merge", "open", "post", "save"])
export type SupervisorDuty = typeof SupervisorDuty.Type

export const checkPriority = (check: { readonly suite: "quick" | "full"; readonly ofBatch: boolean }): PriorityClass =>
  check.ofBatch ? priorities.merge : check.suite === "quick" ? priorities.review : priorities.fullChecks

export const dutyPriority = <K extends DutyKind>(kind: K, facts: DutyFacts<K>): PriorityClass =>
  (dutyKinds[kind].priority as (facts: DutyFacts<K>) => PriorityClass)(facts)

// ---------------------------------------------------------------- ids

const readDutyId = (id: string) => {
  // Until 2026-12-24 a CTO had the duty `rethink` after a second failed review, and a store of then has it
  const [, kind, subject, address] = /^([a-z-]+):(.+):([^:]+)$/.exec(id.replace(/^rethink:/, "resolve-review:")) ?? []
  return Schema.is(DutyKind)(kind) && subject !== undefined && Schema.is(Address)(address) ? { kind, subject, address } : undefined
}

/** `kind:subject:address`. */
export const DutyId = Schema.String.pipe(
  Schema.check(Schema.makeFilter((id: string) => readDutyId(id) !== undefined, { expected: "the id of a duty: <kind>:<subject>:<address>" })),
  Schema.brand("DutyId")
)
export type DutyId = typeof DutyId.Type

export interface DutyParts {
  readonly kind: DutyKind
  readonly subject: string
  readonly address: Address
}

export const dutyId = ({ kind, subject, address }: DutyParts): DutyId => DutyId.make(`${kind}:${subject}:${address}`)
export const parseDutyId = (id: DutyId): DutyParts => {
  const parts = readDutyId(id)
  if (parts === undefined) throw new Error(`not the id of a duty: ${id}`)
  return parts
}

export const Owed = Schema.Struct({ id: DutyId, address: Address, kind: DutyKind, subject: Text, since: Time, revision: Sha256 })
export type Owed = typeof Owed.Type

/** The sha256 of the facts in schema field order. The same facts give the same one, however a list is sorted. */
export const dutyRevision = <K extends DutyKind>(kind: K, facts: DutyFacts<K>): Sha256 => {
  const schema = dutyKinds[kind].facts as unknown as Schema.Struct<Schema.Struct.Fields> & Schema.Codec<Record<string, unknown>, Record<string, unknown>>
  const known = Result.getOrThrow(Schema.encodeUnknownResult(schema)(facts, { onExcessProperty: "error" }))
  return sha256(canonical(Object.keys(schema.fields).map((name) => sorted(known[name]))))
}

const sorted = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sorted).sort((a, b) => (canonical(a) < canonical(b) ? -1 : 1))
  if (value === null || typeof value !== "object") return value
  return Object.fromEntries(Object.entries(value).map(([key, one]) => [key, sorted(one)]))
}

const dutyMessages = Uuid.make("0b5f3c52-6f6d-5f0e-9a39-6d737461636b")

/** The same attempt has the same id, so it is never written twice, and a new one is never taken for an old one. */
export const dutyMessageId = (message: { readonly duty: DutyId; readonly revision: Sha256; readonly given: number; readonly attempt: number }): Uuid =>
  uuidV5(dutyMessages, canonical([message.duty, message.revision, message.given, message.attempt]))

