import { Clock, Effect } from "effect"
import type { Day } from "../schema/ids.ts"
import { inList } from "../schema/telemetry.ts"
import type { DigestLines } from "../schema/telemetry.ts"
import { Store } from "../services/store.ts"
import { settings } from "../settings.ts"
import { beforeDay, dayAt, percentile, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

// The programs of mstack: how long each one took, and what broke.

/** The rows have the word of the form too, such as `record put`, and the list only has it for `account`. */
const programOf = ({ calls }: DigestLines, written: string) => {
  const { program } = calls.fields
  const whole = inList(program, written)
  return whole === "other" ? inList(program, written.split(" ")[0]!) : whole
}

const dayMillis = 86_400_000

/** The first day of which no call was taken away. The one of the cut has only its last hours. */
const wholeSince = (now: number, keptDays: number): Day => dayAt(new Date(Math.ceil(now / dayMillis - keptDays) * dayMillis).toISOString())

export const callFigures = Effect.fnUntraced(function*(since: Day, lines: DigestLines) {
  const rows = yield* (yield* Store).rows("call", { at: { after: beforeDay(since) } })
  return together(rows, ({ at, exit_code, program, version }) => ({ day: dayAt(at), version, program: programOf(lines, program), exit_code }))
    .map(([its, calls]) => {
      const seconds = calls.map((one) => one.seconds)
      return {
        kind: "calls",
        ...its,
        count: calls.length,
        seconds_p50: percentile(seconds, 0.5),
        seconds_p95: percentile(seconds, 0.95),
        seconds_max: percentile(seconds, 1)
      }
    }) satisfies Figures
})

/** The day from which the calls are complete, when it is after the one that was asked for. */
export const completeSince = Effect.fnUntraced(function*(since: Day) {
  const whole = wholeSince(yield* Clock.currentTimeMillis, (yield* settings).kept.call_days)
  return since < whole ? whole : undefined
})

/** The store has one count for each fingerprint, and not one for each day: all of it is on the last day that it happened. */
export const failureFigures = Effect.fnUntraced(function*(since: Day, lines: DigestLines) {
  const rows = yield* (yield* Store).rows("failure", { last_at: { after: beforeDay(since) } })
  return rows.map(({ class: its, count, fingerprint, last_at, program, version }) =>
    ({ kind: "failures", day: dayAt(last_at), version, fingerprint, program: programOf(lines, program), class: its, count })) satisfies Figures
})
