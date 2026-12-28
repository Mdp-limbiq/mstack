import { Clock, Effect } from "effect"
import type { EventData } from "../schema/events.ts"
import { Positive } from "../schema/ids.ts"
import type { ChangeKind, Role } from "../schema/ids.ts"
import type { WaitsFor } from "../schema/duties.ts"
import type { ChangeRow } from "../schema/tables/index.ts"
import { Store } from "../services/store.ts"
import { inside, joined, lengthOf, less, mostAtOnce } from "./spans.ts"
import type { Span } from "./spans.ts"
import { possibleSpans, workedSpans } from "./work.ts"

// The figures of each day, for `mstack events --stats`. All of them come out of what the store has: nothing is written
// for them. A day is of UTC, as the hours of the store.

export interface DayFigures {
  readonly changes: {
    readonly opened: number
    readonly merged: number
    readonly abandoned: number
    /** The most that were open in one moment, and how many on average while there was any. */
    readonly most_at_once: number
    readonly average_at_once: number
  }
  /** The waits that ended that day. */
  readonly waits: ReadonlyArray<{ readonly role: Role; readonly waits_for: WaitsFor; readonly count: number; readonly minutes: number }>
  /** Hours with no turn and no checks running, and how many of those had something that could go on. */
  readonly nobody_worked: { readonly hours: number; readonly hours_with_work: number }
  /** The items that were prepared and opened with no turn of a CTO. A mark was wrong when its writer gave up at once. */
  readonly opened_by_themselves: { readonly opened: number; readonly abandoned_in_first_turn: number }
  /** By the prompt that each role had: the first review of a change, and what the changes that were merged cost. */
  readonly prompts: ReadonlyArray<PromptFigures>
  /** The words that hooks added to the sessions, only on a day when some were counted. */
  readonly hook_words?: { readonly most_in_a_session: number; readonly sessions_over_the_limit: number }
}

export interface PromptFigures {
  readonly role: Role
  readonly change_kind: ChangeKind
  /** Null when nothing says which one it had. */
  readonly prompt_sha256: string | null
  readonly first_reviews: number
  readonly first_reviews_passed: number
  readonly merged: number
  readonly tokens_in: number
  readonly tokens_cached: number
  readonly tokens_written: number
  readonly tokens_out: number
}

/** The most that a session of a role may get from hooks. */
export const mostHookWords = 300

const dayMillis = 86_400_000
export const dayOf = (at: string): string => at.slice(0, 10)
const round = (value: number, digits: number) => Number(value.toFixed(digits))
const hours = (millis: number) => round(millis / 3_600_000, 2)

const spanOf = ({ ended_at, opened_at }: ChangeRow, now: number): Span => ({
  from: Date.parse(opened_at),
  to: ended_at === null ? now : Date.parse(ended_at)
})

export const waitsOf = (events: ReadonlyArray<EventData["duty.waited"]>): DayFigures["waits"] =>
  [...Map.groupBy(events, ({ role, waits_for }) => `${role} ${waits_for}`)].sort(([a], [b]) => (a < b ? -1 : 1)).map(([, all]) => ({
    role: all[0]!.role,
    waits_for: all[0]!.waits_for,
    count: all.length,
    minutes: round(all.reduce((sum, { seconds }) => sum + seconds, 0) / 60, 1)
  }))

/** The events after a position. The first one is 1, and 0 is before all of them. */
export const since = (position: number) => (position > 0 ? { seq: { after: Positive.make(position) } } : {})

type Add = Omit<Partial<PromptFigures>, "role" | "change_kind" | "prompt_sha256">

/** What each day adds to the prompts of the roles that had a session in a change. */
const promptFigures = Effect.fnUntraced(function*(changes: ReadonlyArray<ChangeRow>) {
  const store = yield* Store
  const byName = new Map(changes.map((change) => [change.name as string, change]))
  const sessions = new Map((yield* store.rows("session")).map((one) => [one.id, one]))
  const started = (yield* store.rows("event", { kind: "session.started" }, { order: ["seq"] })).map(({ at, data }) => ({ at, ...(data as EventData["session.started"]) }))
  /** The prompt of the last session of that role in the change, until then. */
  const promptOf = (change: string, role: Role, until: string) =>
    started.findLast(({ at, role: its, session }) => its === role && at <= until && sessions.get(session)?.change === change)?.prompt_hash ?? null

  const all = new Map<string, PromptFigures & { readonly day: string }>()
  const add = (at: string, change: ChangeRow, role: Role, more: Add) => {
    const its = { day: dayOf(at), role, change_kind: change.kind, prompt_sha256: promptOf(change.name, role, at) }
    const key = Object.values(its).join(" ")
    const nothing = { first_reviews: 0, first_reviews_passed: 0, merged: 0, tokens_in: 0, tokens_cached: 0, tokens_written: 0, tokens_out: 0 }
    const before = all.get(key) ?? { ...its, ...nothing }
    const sum = Object.fromEntries(Object.keys(nothing).map((name) => [name, before[name as keyof typeof nothing] + (more[name as keyof Add] ?? 0)]))
    all.set(key, { ...before, ...sum })
  }

  const firsts = new Set<string>()
  const reviews = yield* store.rows("review", { subject_kind: "change", round: Positive.make(1), state: { in: ["passed", "failed"] } }, { order: ["at"] })
  for (const { at, state, subject } of reviews) {
    const change = byName.get(subject)
    if (change === undefined || firsts.has(subject)) continue
    firsts.add(subject)
    const roles = new Set([...sessions.values()].filter((one) => one.change === change.name).map(({ role }) => role))
    for (const role of roles) add(at, change, role, { first_reviews: 1, first_reviews_passed: state === "passed" ? 1 : 0 })
  }

  const used = Map.groupBy(yield* store.rows("usage"), ({ change }) => change)
  for (const change of changes) {
    if (change.state !== "merged" || change.ended_at === null) continue
    for (const [role, turns] of Map.groupBy(used.get(change.name) ?? [], ({ role }) => role)) {
      // Its scouts, summaries and searches too
      const sum = (of: "tokens_in" | "tokens_cached" | "tokens_written" | "tokens_out") => turns.reduce((total, turn) => total + turn[of], 0)
      add(change.ended_at, change, role, {
        merged: 1, tokens_in: sum("tokens_in"), tokens_cached: sum("tokens_cached"), tokens_written: sum("tokens_written"), tokens_out: sum("tokens_out")
      })
    }
  }
  const order = ({ change_kind, prompt_sha256, role }: PromptFigures) => `${role} ${change_kind} ${prompt_sha256}`
  return Map.groupBy([...all.values()].sort((a, b) => (order(a) < order(b) ? -1 : 1)), ({ day }) => day)
})

/** The changes that nobody had to open, and that ended before the second turn of their writer. */
const openedAlone = Effect.fnUntraced(function*(changes: ReadonlyArray<ChangeRow>) {
  const store = yield* Store
  const opened = yield* store.rows("event", { kind: "change.opened" })
  const alone = new Set(opened.filter(({ data }) => (data as EventData["change.opened"]).by === "supervisor").map(({ subject }) => subject))
  const turns = new Map<string, number>()
  for (const { address, turn } of yield* store.rows("session")) turns.set(address, (turns.get(address) ?? 0) + turn)
  const its = changes.filter(({ name }) => alone.has(name))
  return {
    opened: its,
    wrong: its.filter(({ state, writer }) => state === "abandoned" && (turns.get(writer) ?? 0) <= 1)
  }
})

/** By day, what each session had by its end. */
const hookWords = Effect.fnUntraced(function*() {
  const counts = new Map<string, Map<string, number>>()
  for (const { at, data } of yield* (yield* Store).rows("event", { kind: "session.words-added" }, { order: ["seq"] })) {
    const { session, words } = data as EventData["session.words-added"]
    const ofDay = counts.get(dayOf(at)) ?? new Map<string, number>()
    // All that the session has until then: the limit is of the session, and not of the day
    const before = Math.max(0, ...[...counts.values()].map((one) => one.get(session) ?? 0))
    counts.set(dayOf(at), ofDay.set(session, before + words))
  }
  return counts
})

/** One for each day, from the one of the first event after a position until today. */
export const figuresByDay = Effect.fnUntraced(function*(after = 0) {
  const store = yield* Store
  const now = yield* Clock.currentTimeMillis
  const first = yield* store.row("event", since(after), { order: ["seq"] })
  if (first === undefined) return []

  const changes = yield* store.rows("change", {}, { order: ["opened_at", "name"] })
  const waited = yield* store.rows("event", { kind: "duty.waited" }, { order: ["seq"] })
  const alone = yield* openedAlone(changes)
  const words = yield* hookWords()
  const prompts = yield* promptFigures(changes)
  const worked = yield* workedSpans(now)
  const possible = yield* possibleSpans(now)

  const start = Date.parse(`${dayOf(first.at)}T00:00:00.000Z`)
  const days = Array.from({ length: Math.floor((now - start) / dayMillis) + 1 }, (_, index) => start + index * dayMillis)
  return days.map((from) => {
    const day = dayOf(new Date(from).toISOString())
    const span: Span = { from: Math.max(from, Date.parse(first.at)), to: Math.min(from + dayMillis, now) }
    const isOf = (at: string | null) => at !== null && dayOf(at) === day
    const endedAs = (state: ChangeRow["state"]) => changes.filter((one) => one.state === state && isOf(one.ended_at)).length
    const open = inside(changes.map((one) => spanOf(one, now)), { from, to: Math.min(from + dayMillis, now) })
    const quiet = less(joined([span]), worked)
    const withWork = lengthOf(quiet) - lengthOf(less(quiet, possible))
    const added = [...words.get(day)?.values() ?? []]
    const figures: DayFigures = {
      changes: {
        opened: changes.filter(({ opened_at }) => isOf(opened_at)).length,
        merged: endedAs("merged"),
        abandoned: endedAs("abandoned"),
        most_at_once: mostAtOnce(open),
        average_at_once: open.length === 0 ? 0 : round(lengthOf(open) / lengthOf(joined(open)), 2)
      },
      waits: waitsOf(waited.filter(({ at }) => isOf(at)).map(({ data }) => data as EventData["duty.waited"])),
      nobody_worked: { hours: hours(lengthOf(quiet)), hours_with_work: hours(withWork) },
      opened_by_themselves: {
        opened: alone.opened.filter(({ opened_at }) => isOf(opened_at)).length,
        abandoned_in_first_turn: alone.wrong.filter(({ ended_at }) => isOf(ended_at)).length
      },
      prompts: (prompts.get(day) ?? []).map(({ day: _, ...one }) => one),
      ...(added.length === 0
        ? {}
        : { hook_words: { most_in_a_session: Math.max(...added), sessions_over_the_limit: added.filter((count) => count > mostHookWords).length } })
    }
    return { day, figures }
  })
})
