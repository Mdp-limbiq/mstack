import { Effect } from "effect"
import { roleOf } from "../schema/address.ts"
import { dutyKinds, parseDutyId } from "../schema/duties.ts"
import type { DutyKind, WaitsFor } from "../schema/duties.ts"
import type { EventData } from "../schema/events.ts"
import type { Role } from "../schema/ids.ts"
import type { SessionRow } from "../schema/tables/index.ts"
import { Store } from "../services/store.ts"
import { momentsOf } from "./history.ts"
import { joined, less } from "./spans.ts"
import type { Span, Spans } from "./spans.ts"

// When somebody worked, and when there was something to work on.

/** What is given together arrives in this time. */
const together = 5_000

const byKey = <A>(all: ReadonlyArray<A>, key: (one: A) => string) => Map.groupBy(all, key)

/**
 * The turns of the sessions. The end of each one is in its row `turn` of `usage`, and its start is an event. For one of before that event it
 * started when the first message after the one before arrived, or at the end of the one before when something was already
 * waiting, or when it is a round of a goal.
 */
const turnSpans = Effect.fnUntraced(function*(now: number) {
  const store = yield* Store
  const ends = byKey(yield* store.rows("usage", { purpose: "turn" }), ({ session }) => session)
  const given = byKey((yield* store.rows("inbox", { wakes: "yes" })).filter(({ given_to }) => given_to !== null), ({ given_to }) => given_to!)
  const opened = new Map((yield* store.rows("event", { kind: "session.started" })).map(({ at, data }) =>
    [(data as EventData["session.started"]).session, Date.parse(at)]))
  const begun = byKey(
    (yield* store.rows("event", { kind: "session.turn-started" }, { order: ["seq"] })).map(({ at, data }) =>
      ({ session: (data as EventData["session.turn-started"]).session, at: Date.parse(at) })),
    ({ session }) => session
  )

  const spansOf = ({ id, state }: SessionRow): ReadonlyArray<Span> => {
    const arrived = (given.get(id) ?? []).map(({ at }) => Date.parse(at)).sort((a, b) => a - b)
    const its = (ends.get(id) ?? []).map(({ at }) => Date.parse(at)).sort((a, b) => a - b)
    if (["starting", "busy", "waiting"].includes(state)) its.push(now)
    const spans: Array<Span> = []
    for (const end of its) {
      const last = spans.at(-1)
      // One that began and asked nothing of a model has no end
      const start = begun.get(id)?.findLast(({ at }) => at <= end && at >= (last?.to ?? -Infinity))
      if (start !== undefined) {
        spans.push({ from: start.at, to: end })
        continue
      }
      const after = last?.to ?? opened.get(id) ?? -Infinity
      const wasWaiting = last !== undefined && arrived.some((at) => at > last.from + together && at <= last.to)
      const first = arrived.find((at) => at > after && at <= end)
      const from = wasWaiting ? last.to : last === undefined && after > -Infinity ? after : first ?? last?.to ?? end
      spans.push({ from: Math.min(from, end), to: end })
    }
    return spans
  }
  return (yield* store.rows("session")).flatMap(spansOf)
})

const checkSpans = Effect.fnUntraced(function*(now: number) {
  const all = yield* (yield* Store).rows("check_result")
  return all.flatMap(({ ended_at, started_at, state }) =>
    // Nobody knows when one that was cut ended
    state === "interrupted" ? [] : [{ from: Date.parse(started_at), to: ended_at === null ? now : Date.parse(ended_at) }])
})

/** A session in a turn, or a run of the checks. */
export const workedSpans = Effect.fnUntraced(function*(now: number) {
  return joined([...yield* turnSpans(now), ...yield* checkSpans(now)])
})

// ---------------------------------------------------------------- what could go on

/** Nobody of the team can do anything about these. */
const fromOutside: ReadonlySet<WaitsFor> = new Set(["owner", "account", "limit"])

/** Without quota for one of these, nothing new can start. */
const starts: ReadonlySet<Role> = new Set(["general-cto", "line-cto", "infrastructure-cto", "writer"])

interface Wait {
  readonly kind: DutyKind
  readonly role: Role
  readonly subject: string
  readonly waits_for: WaitsFor
  readonly span: Span
}

const outsideWaits = Effect.fnUntraced(function*(now: number) {
  const store = yield* Store
  const waitOf = (duty: Parameters<typeof parseDutyId>[0], waits_for: WaitsFor, span: Span): ReadonlyArray<Wait> => {
    const { address, kind, subject } = parseDutyId(duty)
    return fromOutside.has(waits_for) ? [{ kind, role: roleOf(address), subject, waits_for, span }] : []
  }
  const ended = (yield* store.rows("event", { kind: "duty.waited" })).flatMap(({ at, data }) => {
    const { duty, seconds, waits_for } = data as EventData["duty.waited"]
    return waitOf(duty, waits_for, { from: Date.parse(at) - seconds * 1000, to: Date.parse(at) })
  })
  const still = (yield* store.rows("duty_state")).flatMap(({ duty, waits_for, waits_since }) =>
    waits_for === null || waits_since === null ? [] : waitOf(duty, waits_for, { from: Date.parse(waits_since), to: now }))
  return [...ended, ...still]
})

/** The hours in which the owner did not want the team to work. */
const pauses = Effect.fnUntraced(function*(now: number) {
  const events = yield* (yield* Store).rows("event", { kind: { in: ["service.paused", "service.resumed"] } }, { order: ["seq"] })
  return joined(events.flatMap(({ at, kind }, index) =>
    kind === "service.paused" ? [{ from: Date.parse(at), to: index + 1 < events.length ? Date.parse(events[index + 1]!.at) : now }] : []))
})

const spansOf = (all: ReadonlyArray<{ readonly span: Span }>): Spans => joined(all.map(({ span }) => span))

/**
 * When a role could have gone on or started something. One of these was there:
 * - a change that was open and did not wait for the owner, for quota or for a limit;
 * - an item that was ready to open and had no change, with quota for who opens and writes it, and with no limit of its
 *   request in the way;
 * - a request whose next step was of the general CTO, with the same two, and with no question waiting for the owner:
 *   what the CTO asks before it takes a request names no request.
 * And never in a pause.
 */
export const possibleSpans = Effect.fnUntraced(function*(now: number) {
  const store = yield* Store
  const waits = yield* outsideWaits(now)
  const changes = (yield* store.rows("change")).map(({ ended_at, item, name, opened_at }) => ({
    name: name as string,
    item: item as string | null,
    span: { from: Date.parse(opened_at), to: ended_at === null ? now : Date.parse(ended_at) }
  }))
  const ofChanges = changes.flatMap(({ name, span }) =>
    less([span], spansOf(waits.filter(({ kind, subject }) => dutyKinds[kind].subject === "change" && subject === name))))

  const moments = yield* momentsOf(now)
  const requestOf = new Map(moments.flatMap(({ ready }) => ready.map(({ id, request }) => [id, request] as const)))
  const limited = waits.filter(({ waits_for }) => waits_for === "limit").map(({ kind, span, subject }) => {
    const item = dutyKinds[kind].subject === "change" ? changes.find(({ name }) => name === subject)?.item : undefined
    return { request: dutyKinds[kind].subject === "change" ? requestOf.get(item ?? "") : subject, span }
  })
  const noQuota = waits.filter(({ role, waits_for }) => waits_for === "account" && starts.has(role))
  const limitsOf = (id: string | null) => limited.filter(({ request }) => request === id)

  const ready = Map.groupBy(moments.flatMap(({ from, ready, to }) => ready.map((one) => ({ ...one, span: { from, to } }))), ({ id }) => id)
  const ofItems = [...ready].flatMap(([id, its]) =>
    less(spansOf(its), spansOf([...changes.filter(({ item }) => item === id), ...noQuota, ...limitsOf(its[0]!.request)])))

  const taking = Map.groupBy(
    moments.flatMap(({ asked, from, requests, to }) => (asked ? [] : requests.map((id) => ({ id, span: { from, to } })))),
    ({ id }) => id
  )
  const ofRequests = [...taking].flatMap(([id, its]) =>
    less(spansOf(its), spansOf([...waits.filter(({ subject }) => subject === id), ...noQuota, ...limitsOf(id)])))
  return less(joined([...ofChanges, ...ofItems, ...ofRequests]), yield* pauses(now))
})
