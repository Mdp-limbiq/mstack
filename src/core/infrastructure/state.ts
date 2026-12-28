import { Effect, Result, Schema } from "effect"
import { Place } from "../program/place.ts"
import { recordsRef } from "../records/places.ts"
import { Uuid } from "../schema/ids.ts"
import { InfraEventKind } from "../schema/infra-events.ts"
import { readMessageBody } from "../schema/message-text.ts"
import { readRecord, recordKinds } from "../schema/records/index.ts"
import type { Project } from "../schema/records/project.ts"
import { pathHeading } from "../schema/records/product.ts"
import type { RecordKind } from "../schema/records/record.ts"
import { today } from "../records/write.ts"
import { Git } from "../services/platform.ts"
import { Records } from "../services/records.ts"
import type { ValueOf } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { eventsOfBills } from "./bills.ts"
import { datesOf } from "./dates.ts"
import { answersFor, eventId, readEvent, tellEvent } from "./events.ts"
import type { InfraEvent } from "./events.ts"
import { eventsOfNotices } from "./notices.ts"
import { eventsOfReleases } from "./releases.ts"

/** The ones that a session was given in a message. */
const givenTo = Effect.fnUntraced(function*(session: Uuid) {
  const store = yield* Store
  const messages = yield* store.rows("inbox", { given_to: session, kind: { in: [...InfraEventKind.literals] } })
  return new Set(yield* Effect.forEach(messages, ({ body_path, body_sha256, kind }) =>
    store.readText({ path: body_path, sha256: body_sha256 }).pipe(
      Effect.flatMap((text) => Effect.fromResult(readMessageBody(kind as InfraEventKind, text))),
      Effect.map((body) => (body as { readonly event: Uuid }).event)
    )))
})

/** What a session was given and is still open. */
export const isHeldBy = Effect.fnUntraced(function*(session: Uuid) {
  const open = yield* (yield* Store).rows("infra_event", { answered_at: null })
  if (open.length === 0) return false
  const mine = yield* givenTo(session)
  return open.some(({ id }) => mine.has(id))
})

const isId = Schema.is(Uuid)
const oldAnswer = Schema.is(Schema.Struct({ event: Uuid, did: Schema.String }))

/** Only explicit ids acknowledge events. Keep the descriptions that 2.0.3 wrote. Everything else is free text. */
const answersOf = (header: object): ReadonlyArray<readonly [Uuid, string]> => {
  if (!("answered" in header) || !Array.isArray(header.answered)) return []
  return header.answered.flatMap((one: unknown) => {
    if (isId(one)) return [[one, ""] as const]
    return oldAnswer(one) ? [[one.event, one.did] as const] : []
  })
}

/** A write can be cut after the commit. Only the named events that are still open change. */
export const closeAnswered = Effect.gen(function*() {
  const state = yield* (yield* Records).find("infrastructure-state")
  const answered = new Map(answersOf(state?.value.header ?? {}))
  if (answered.size === 0) return
  const store = yield* Store
  const open = (yield* store.rows("infra_event", { answered_at: null })).filter(({ id }) => answered.has(id))
  if (open.length === 0) return
  yield* store.transaction((tx) =>
    Effect.forEach(open, ({ id }) => tx.update("infra_event", { id, answered_at: null }, { answered_at: tx.at, did: answered.get(id) || null }), { discard: true })
  )
})

/** What each version of `state.md` answered, and what was closed with `flag settle`. */
export const answeredSoFar = Effect.gen(function*() {
  const records = yield* Records
  const states = yield* records.history("infrastructure-state")
  const settled = (yield* records.decisionLog).flatMap(({ actor, evidence, why }) => {
    if (actor !== answersFor) return []
    const id = /^event ([0-9a-f-]{36})$/.exec(evidence)?.[1]
    return id === undefined ? [] : [[id, why] as const]
  })
  return new Map<string, string>([...settled, ...states.flatMap(({ value }) => answersOf(value.header))])
})

/** The trigger reader restores its events in the transaction that reads their previous values. */
export { tellEvent as enter }

/**
 * Tells of the events that the store does not have. In a store that was made again, the ones that were answered enter with
 * their answer, and nobody is told of them.
 */
export const bringEvents = Effect.fnUntraced(function*(all: ReadonlyArray<InfraEvent>) {
  if (all.length === 0) return []
  const store = yield* Store
  const known = new Set((yield* store.rows("infra_event", { id: { in: all.map(({ id }) => id) } })).map(({ id }) => id))
  const fresh = all.filter(({ id }) => !known.has(id))
  if (fresh.length === 0) return []
  const before = yield* answeredSoFar
  return yield* store.transaction((tx) => Effect.filter(fresh, (event) => tellEvent(tx, event, before.get(event.id))))
})

// ---------------------------------------------------------------- what the records ask for

/** The days that came. */
const ofDates = Effect.gen(function*() {
  const day = yield* today
  return (yield* datesOf).flatMap(({ due, event }) => (due <= day ? [event] : []))
})

type Aim = Pick<Project, "goal" | "level">
const saysAim = ({ goal, level }: Aim) => `${goal.trim()} (level: ${level})`

/** What a record said each time that it was written since a commit, and what it said then. The newest first. */
const versionsSince = Effect.fnUntraced(function*<K extends "project" | "product">(kind: K, first: string) {
  const { path } = yield* (yield* Place).project
  const git = yield* Git
  const file = recordKinds[kind].path("")
  const lines = yield* git.run(path, ["log", "--format=%H %an", `${first}..${recordsRef}`, "--", file])
  const all = [...lines.split("\n").filter((line) => line !== ""), first].map((line) => ({ commit: line.slice(0, 40), by: line.slice(41) }))
  return yield* Effect.forEach(all, ({ by, commit }) =>
    Effect.map(git.readFile(path, commit, file), (text) => ({
      by,
      value: text === undefined ? undefined : Result.getOrUndefined(readRecord(recordKinds[kind] as unknown as RecordKind, text)) as ValueOf<K> | undefined
    })), { concurrency: 8 })
})

const ofProject = Effect.fnUntraced(function*(first: string) {
  const versions = yield* versionsSince("project", first)
  return versions.flatMap(({ by, value }, at): ReadonlyArray<InfraEvent> => {
    const [is, was] = [value?.header, versions[at + 1]?.value?.header]
    if (is === undefined || was === undefined || (is.goal === was.goal && is.level === was.level)) return []
    const facts = { was: saysAim(was), is: saysAim(is), by: by === "controller" ? by : "general-cto" } as const
    return [{ kind: "goal.changed", id: eventId("goal.changed", "project", { rev: is.rev }), subject: "project", facts }]
  })
})

const saysPath = ({ sections }: ValueOf<"product">) => sections.find(({ heading }) => heading === pathHeading)?.text.trim() || "nothing is written of it"

/**
 * Only what the owner closed counts, beside what they had closed before. A target may be asked for from the first draft, so the
 * first close is compared with that one.
 */
const ofPath = Effect.fnUntraced(function*(first: string) {
  const versions = (yield* versionsSince("product", first)).flatMap(({ value }) => value ?? []).toReversed()
  return versions.flatMap((value, at): ReadonlyArray<InfraEvent> => {
    if (value.header.state !== "closed") return []
    const before = versions.slice(0, at)
    const last = before.findLast(({ header }) => header.state === "closed") ?? before[0]
    if (last === undefined || saysPath(last) === saysPath(value)) return []
    const facts = { was: saysPath(last), is: saysPath(value), by: "controller" } as const
    return [{ kind: "goal.changed", id: eventId("goal.changed", "product", { rev: value.header.rev }), subject: "product", facts }]
  })
})

/**
 * What the target was built on is another thing now. Only since there is a `state.md`: before the first one there is nobody to
 * tell, and that wake reads all of it.
 */
export const eventsOfGoal = Effect.gen(function*() {
  const { path } = yield* (yield* Place).project
  const first = (yield* (yield* Git).log(path, recordsRef, { paths: [recordKinds["infrastructure-state"].path("")] })).at(-1)
  return first === undefined ? [] : [...yield* ofProject(first.commit), ...yield* ofPath(first.commit)]
})

/** What is always looked at: the days, and what production brought to the records. */
export const eventsOfNow = Effect.flatMap(Effect.map(Effect.all([ofDates, eventsOfReleases, eventsOfBills, eventsOfNotices]), (all) => all.flat()), bringEvents)

/**
 * At a start: what a program that was cut did not say, and what a store that was made again does not have. A trigger is made
 * again by the next reading of its measure, and a leak by the next scan.
 */
export const eventsOfRecords = Effect.gen(function*() {
  yield* closeAnswered
  const goal = yield* Effect.flatMap(eventsOfGoal, bringEvents)
  return [...yield* eventsOfNow, ...goal]
})

/** The rows that nobody answered, with their facts. */
export const openEvents = Effect.gen(function*() {
  const rows = yield* (yield* Store).rows("infra_event", { answered_at: null }, { order: ["at", "id"] })
  return yield* Effect.forEach(rows, (row) => Effect.map(readEvent(row), (event) => ({ at: row.at, event })))
})
