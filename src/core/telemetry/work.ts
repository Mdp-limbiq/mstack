import { Effect } from "effect"
import type { EventData } from "../schema/events.ts"
import type { Day } from "../schema/ids.ts"
import { inList } from "../schema/telemetry.ts"
import type { DigestLines } from "../schema/telemetry.ts"
import { Store } from "../services/store.ts"
import { beforeDay, dayAt, noVersion, percentile, percentileIfAny, rounded, sumOf, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

// The work of the project: its checks, its reviews, its changes and its tokens.

/** On the day that each one started: one that is running, or that was cut, has no other. */
export const checkFigures = Effect.fnUntraced(function*(since: Day) {
  const rows = yield* (yield* Store).rows("check_result", { started_at: { after: beforeDay(since) } })
  return together(rows, ({ started_at, state, suite }) => ({ day: dayAt(started_at), suite, state })).map(([its, runs]) => {
    const seconds = runs.flatMap((one) => one.seconds ?? [])
    return { kind: "checks", ...noVersion, ...its, count: runs.length, seconds_p50: percentileIfAny(seconds, 0.5), seconds_p95: percentileIfAny(seconds, 0.95) }
  }) satisfies Figures
})

/** One for each week, on the day when it was looked at: src/core/operators/checks-time.ts. */
export const checkWeeks = Effect.fnUntraced(function*(since: Day) {
  const events = yield* (yield* Store).rows("event", { kind: "check.week", at: { after: beforeDay(since) } })
  return events.map(({ at, data }) => ({ kind: "check_weeks", day: dayAt(at), ...noVersion, ...data as EventData["check.week"] })) satisfies Figures
})

export const reviewFigures = Effect.fnUntraced(function*(since: Day) {
  const rows = yield* (yield* Store).rows("review", { at: { after: beforeDay(since) } })
  return together(rows, ({ at, round, scope, state }) => ({ day: dayAt(at), round, state, scope }))
    .map(([its, reviews]) => ({ kind: "reviews", ...noVersion, ...its, count: reviews.length })) satisfies Figures
})

/** On the day that each one ended. */
export const changeFigures = Effect.fnUntraced(function*(since: Day) {
  const store = yield* Store
  const submissions = Map.groupBy(yield* store.rows("submission"), ({ change }) => change)
  const ended = (yield* store.rows("change", { ended_at: { after: beforeDay(since) } })).flatMap((change) => {
    const outcome = change.state
    if ((outcome !== "merged" && outcome !== "abandoned") || change.ended_at === null) return []
    const minutes = Math.max(0, Date.parse(change.ended_at) - Date.parse(change.opened_at)) / 60_000
    return [{ day: dayAt(change.ended_at), change_kind: change.kind, outcome, minutes, rounds: submissions.get(change.name)?.length ?? 0 }]
  })
  return together(ended, ({ change_kind, day, outcome }) => ({ day, change_kind, outcome })).map(([its, changes]) => {
    const minutes = changes.map((one) => one.minutes)
    return {
      kind: "changes",
      ...noVersion,
      ...its,
      count: changes.length,
      rounds_p50: percentile(changes.map(({ rounds }) => rounds), 0.5),
      minutes_p50: rounded(percentile(minutes, 0.5), 1),
      minutes_p95: rounded(percentile(minutes, 0.95), 1)
    }
  }) satisfies Figures
})

export const tokenFigures = Effect.fnUntraced(function*(since: Day, { tokens }: DigestLines) {
  const rows = yield* (yield* Store).rows("usage", { at: { after: beforeDay(since) } })
  return together(rows, ({ at, model, role }) => ({ day: dayAt(at), role, model: inList(tokens.fields.model, model) })).map(([its, turns]) => ({
    kind: "tokens",
    ...noVersion,
    ...its,
    turns: turns.filter(({ purpose }) => purpose === "turn").length,
    tokens_in: sumOf(turns, ({ tokens_in }) => tokens_in),
    tokens_cached: sumOf(turns, ({ tokens_cached }) => tokens_cached),
    tokens_written: sumOf(turns, ({ tokens_written }) => tokens_written),
    tokens_out: sumOf(turns, ({ tokens_out }) => tokens_out),
    searches: sumOf(turns, ({ searches }) => searches)
  })) satisfies Figures
})
