import { Clock, Effect } from "effect"
import { flagToRaise } from "../duties/state/raise-flag.ts"
import type { Suite } from "../schema/ids.ts"
import { targetMinutes } from "../schema/records/mstack-yaml.ts"
import type { EventData } from "../schema/events.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { beforeDay, dayAt, percentileIfAny } from "../telemetry/lines.ts"

// Once a week, how long the checks took. No model is called.

const day = 86_400_000
const subject = "checks-time"

type Figures = EventData["check.week"]

/** The Monday of this week, in UTC, and the one before. The first day of all was a Thursday. */
const mondays = (now: number) => {
  const today = Math.floor(now / day)
  const monday = today - (today + 3) % 7
  const at = (days: number) => dayAt(new Date(days * day).toISOString())
  return { monday: at(monday), before: at(monday - 7) }
}

const inMinutes = (seconds: number | null) => seconds === null ? "no runs" : `${(seconds / 60).toFixed(1)} minutes`
const say = ({ full_p90, quick_p90 }: Figures) => `full, ${inMinutes(full_p90)}; quick, ${inMinutes(quick_p90)}`

/** The first time of each week, about the one that ended. A week with no runs has no figure. */
export const lookAtChecksTime = Effect.gen(function*() {
  const store = yield* Store
  const { before, monday } = mondays(yield* Clock.currentTimeMillis)
  const [last] = yield* store.rows("event", { kind: "check.week", at: { after: beforeDay(before) } }, { order: ["-seq"], limit: 1 })
  if (last !== undefined && dayAt(last.at) >= monday) return

  const runs = (yield* store.rows("check_result", { state: { in: ["passed", "failed"] }, started_at: { after: beforeDay(before) } }))
    .filter(({ started_at }) => dayAt(started_at) < monday)
  if (runs.length === 0) return
  const p90 = (suite: Suite) => percentileIfAny(runs.flatMap((run) => run.suite === suite ? run.seconds ?? [] : []), 0.9)
  const now: Figures = { full_p90: p90("full"), quick_p90: p90("quick") }

  const target = (yield* (yield* Records).mstackYaml()).checks.target_minutes ?? targetMinutes
  const isOver = now.full_p90 !== null && now.full_p90 > target * 60
  const isOpen = (yield* store.row("flag", { subject, state: "open" })) !== undefined
  const raise = !isOver || isOpen ? undefined : yield* flagToRaise(store, {
    facts: [subject, monday],
    subject,
    text: `The full checks take more than the target of ${target} minutes. Nine of every ten runs of the week that ended took this or less: ${say(now)}. ` +
      `The week before: ${last === undefined ? "no figure" : say(last.data as Figures)}. ` +
      "Open a change that brings the full ones down to the target, and settle this with its name."
  })
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.event({ actor: "supervisor", kind: "check.week", subject, data: now })
      if (raise !== undefined) yield* raise(tx)
    }))
})
