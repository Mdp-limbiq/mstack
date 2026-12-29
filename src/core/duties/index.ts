import { Clock, Effect, Layer } from "effect"
import { modulesIn } from "../../modules.ts"
import { readHeld } from "../accounts/held.ts"
import { classAfter } from "../admission/rules.ts"
import { requestReturns, Sweep } from "../pending/facts.ts"
import type { Place } from "../program/place.ts"
import { parseAddress } from "../schema/address.ts"
import { dutyId, dutyKinds, dutyKindNames, dutyMessageId, dutyPriority, dutyRevision, parseDutyId } from "../schema/duties.ts"
import type { DutyFacts, DutyKind, PriorityClass, WaitsFor } from "../schema/duties.ts"
import type { BacklogItem } from "../schema/records/backlog.ts"
import { Duties } from "../services/duties.ts"
import type { DutyFile, DutyNeeds, OwedNow, Owing } from "../services/duties.ts"
import type { Files } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import { Stages } from "../services/stages.ts"
import { Store } from "../services/store.ts"
import type { MachineStore } from "../services/store.ts"
import type { NewMessage } from "../services/store.ts"
import { rankOf } from "./items/rank-of.ts"
import { inOneMessage } from "./state/in-one-message.ts"
import { raiseFlag } from "./state/raise-flag.ts"

/** Any of the files. The facts of each one are only known by itself. */
type AnyDuty = DutyFile<DutyKind>
type AnyOwing = Owing<DutyKind>

const loadKinds = Effect.map(Effect.promise(() => modulesIn("core/duties", dutyKindNames)), (found) =>
  dutyKindNames.flatMap((kind) => found[kind] === undefined ? [] : [found[kind].default as AnyDuty]))

/** What only the supervisor knows, so it is kept in the row. The rest is said by the duty each time that it is looked at. */
const keptWaits: ReadonlySet<WaitsFor | null> = new Set(["memory", "check slot", "account"])

/** What is asked once for all of them. */
const readShared = Effect.gen(function*() {
  const store = yield* Store
  const records = yield* Records
  const items = (yield* records.list("backlog")).map(({ value: { header } }) => header)
  const changes = new Map((yield* store.rows("change", { state: "open" })).map(({ item, name }) => [name as string, item]))
  const asked = (yield* records.list("decision")).filter(({ value: { header } }) => header.state === "asked").map(({ value: { header } }) => header)
  const answered = new Set((yield* store.rows("outbox", { kind: "reply" })).map(({ reply_to }) => reply_to))
  const questions = (yield* store.rows("outbox", { kind: "question" })).filter(({ message }) => !answered.has(message))
  const dropped = new Set((yield* store.rows("inbox", { kind: "question", state: "dropped" })).map(({ message }) => message))
  const open = questions.filter(({ message }) => !dropped.has(message))
  const sent = new Map((yield* store.rows("event", { kind: "question", subject: { in: open.map(({ subject }) => subject) } }))
    .map(({ at, data }) => [(data as { readonly message: string }).message, at as string]))
  const now = new Date(yield* Clock.currentTimeMillis).toISOString()
  const asks = new Map<string, string>()
  for (const { from_address, message } of open) {
    const at = sent.get(message) ?? now
    if ((asks.get(from_address) ?? "") < at) asks.set(from_address, at)
  }
  return {
    items: new Map(items.map((item) => [item.id as string, item])),
    changes,
    /** A question holds older work. Without an hour of its own, work cannot be known to be newer. */
    waitsForReply: (address: string, since?: string) => {
      const asked = asks.get(address)
      return asked !== undefined && (since === undefined || since <= asked || since >= now)
    },
    /** By the limit that the owner put in a request. */
    heldBy: yield* readHeld(),
    blockedByOwner: new Set<string>(asked.flatMap(({ blocks }) => blocks))
  }
})
type Shared = Effect.Success<typeof readShared>

const itemOf = (shared: Shared, kind: DutyKind, subject: string): BacklogItem | undefined => {
  const item = dutyKinds[kind].subject === "change" ? shared.changes.get(subject) : undefined
  return item == null ? undefined : shared.items.get(item)
}

/** One that asked something goes on with the answer. Nobody waits to answer: two that ask each other would never end. */
const waitsOf = (shared: Shared, kind: DutyKind, owing: AnyOwing): WaitsFor | null => {
  const { subject, waits_for } = owing
  if (waits_for !== undefined) return waits_for
  if (!dutyKinds[kind].waitsForReply) return null
  const item = itemOf(shared, kind, subject)
  if (item !== undefined && shared.blockedByOwner.has(item.id)) return "owner"
  // The writer and reviewer wait for the CTO who can unblock the item.
  if (item?.state === "blocked" && dutyKinds[kind].direct) return "cto"
  if (dutyKinds[kind].requestState === "confirmed" && [...shared.items.values()].some(({ id, request }) => request === subject && shared.blockedByOwner.has(id))) return "owner"
  return shared.waitsForReply(owing.address, owing.since) ? "reply" : null
}

const make = Effect.gen(function*() {
  const store = yield* Store
  const needs = yield* Effect.context<DutyNeeds | Files | MachineStore>()
  const kinds = yield* loadKinds
  const lastDone = requestReturns()

  const idOf = (kind: DutyKind, { address, facts, revision, subject }: AnyOwing) => ({
    id: dutyId({ kind, subject, address }),
    revision: revision ?? dutyRevision(kind, facts as DutyFacts<DutyKind>)
  })

  const owedOf = Effect.fnUntraced(function*(file: AnyDuty, shared: Shared) {
    const { kind } = file
    const now = yield* Clock.currentTimeMillis
    const owing = yield* Effect.provideService(file.owes, Sweep, { ...shared, lastDone })
    return yield* Effect.forEach(owing, Effect.fnUntraced(function*(one: AnyOwing) {
      const { id, revision } = idOf(kind, one)
      const row = yield* store.row("duty_state", { duty: id, revision })
      const waits = shared.heldBy({ ...one, passed_to: row?.passed_to ?? null }) !== undefined
        ? "limit" as const
        : row !== undefined && (row.passed_to !== null || (kind === "pending" && row.given > 0))
        ? "cto" as const
        : waitsOf(shared, kind, one) ?? (keptWaits.has(row?.waits_for ?? null) ? row!.waits_for : null)
      const item = itemOf(shared, kind, one.subject)
      const its = dutyPriority(kind, one.facts as DutyFacts<DutyKind>)
      const waited = row?.waits_since != null && keptWaits.has(row.waits_for) ? now - Date.parse(row.waits_since) : 0
      const owed: OwedNow = {
        id,
        kind,
        subject: one.subject,
        address: one.address,
        revision,
        // The first time that it was seen, for the ones that no message announced
        since: row !== undefined && row.since < one.since ? row.since : one.since,
        ...(item !== undefined && rankOf(item, shared.items.values())),
        class: its,
        priority: classAfter(its, waited),
        says: file.says(one),
        given: row?.given ?? 0,
        attempt: row?.attempt ?? 0,
        waits_for: waits,
        passed_to: row?.passed_to ?? null
      }
      return owed
    }))
  })

  const flagOf = (kind: DutyKind, says: string) =>
    raiseFlag(store, {
      facts: ["duties", says],
      subject: "duties",
      text: `What is owed cannot be known for the duty \`${kind}\`, and maybe for others, so nobody is told of it: ${says}`
    })

  /** What unblocks most goes first, and then the order of the backlog. */
  const inOrder = (a: OwedNow, b: OwedNow) =>
    a.priority - b.priority || (b.unblocks ?? 0) - (a.unblocks ?? 0) ||
    (a.order ?? 0) - (b.order ?? 0) || (a.since < b.since ? -1 : a.since > b.since ? 1 : a.id < b.id ? -1 : 1)

  const now = Effect.gen(function*() {
    const shared = yield* readShared
    // Each change costs several programs of git, so all the kinds see the one look
    const stages = yield* Stages
    const open = yield* Effect.cached(stages.open)
    const all = yield* Effect.forEach(kinds, (file) =>
      owedOf(file, shared).pipe(Effect.provideService(Stages, { ...stages, open }), Effect.catch((error) => Effect.as(flagOf(file.kind, error.message), [] as ReadonlyArray<OwedNow>))))
    return all.flat().sort(inOrder)
  }).pipe(Effect.provideContext(needs))

  const kindOf = (kind: DutyKind) => kinds.find((file) => file.kind === kind)

  /** As its own kind says it now, with the same revision. */
  const find = Effect.fnUntraced(function*({ id, revision }: Pick<OwedNow, "id" | "revision">) {
    const { kind } = parseDutyId(id)
    const file = kindOf(kind)
    if (file === undefined) return undefined
    const one = (yield* file.owes).find((owing) => {
      const its = idOf(kind, owing)
      return its.id === id && its.revision === revision
    })
    return one === undefined ? undefined : { file, one }
  }, Effect.provideContext(needs))

  const message = Effect.fnUntraced(function*(duty: OwedNow) {
    const { address, attempt, given, id, kind, revision, says, subject } = duty
    const file = kindOf(kind)
    const found = file?.message === undefined ? undefined : yield* find(duty)
    const its: NewMessage = found?.file.message === undefined
      ? { kind: "duty", from: "supervisor", to: address, subject, body: { text: `You owe ${says}.` } }
      : yield* found.file.message(found.one)
    const parts = parseAddress(address)
    const change = "change" in parts ? parts.change : undefined
    const body = its.kind === "duty" ? { text: yield* inOneMessage(store, (its.body as { readonly text: string }).text) } : its.body
    return { ...(change === undefined ? {} : { change }), ...its, body, id: dutyMessageId({ duty: id, revision, given, attempt }) } as NewMessage
  }, Effect.provideContext(needs))

  return Duties.of({ now, holds: (duty) => Effect.map(find(duty), (one) => one !== undefined), message })
})

/** What each one owes: one file of this folder for each kind of duty. */
export const layerDuties = Layer.effect(Duties, make)
