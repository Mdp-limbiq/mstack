import { Effect } from "effect"
import type { Day, Uuid } from "../schema/ids.ts"
import type { SessionTimeRow } from "../schema/tables/index.ts"
import type { SessionTimes } from "../services/host.ts"
import { Store } from "../services/store.ts"
import { dayAt, noVersion, sumOf, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

// How long the model and the tools of each role took. dsh measures it, and the store keeps what it said last: a digest is
// made also when no dsh runs.

/** In place of what it said before on this day, so the turns of before are not counted again. */
export const keepTimes = Effect.fnUntraced(function*(id: Uuid, times: SessionTimes) {
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      const row = yield* tx.row("session", { id })
      if (row !== undefined) yield* tx.put("session_time", { session: id, day: dayAt(tx.at), role: row.role, ...times })
    })
  )
})

const nothing: SessionTimes = { llm_ms: 0, tool_ms: 0, ttft_ms: 0, ttft_steps: 0 }

/** A killed dsh may come back with less in its log than what it had said, and then nothing is of that day. */
const ofItsDay = (row: SessionTimeRow, before: SessionTimes = nothing) => {
  const since = (figure: keyof SessionTimes) => Math.max(0, row[figure] - before[figure])
  return { day: row.day, role: row.role, llm_ms: since("llm_ms"), tool_ms: since("tool_ms"), ttft_ms: since("ttft_ms"), ttft_steps: since("ttft_steps") }
}

export const timeFigures = Effect.fnUntraced(function*(since: Day) {
  // Also the days before: the first one that was asked for is the difference with them
  const rows = yield* (yield* Store).rows("session_time", {}, { order: ["day"] })
  const days = [...Map.groupBy(rows, ({ session }) => session).values()].flatMap((its) => its.map((row, at) => ofItsDay(row, its[at - 1])))
  // One that did nothing on a day says the same as the day before when it is closed
  const worked = days.filter(({ day, llm_ms, tool_ms, ttft_ms, ttft_steps }) => day >= since && llm_ms + tool_ms + ttft_ms + ttft_steps > 0)
  return together(worked, ({ day, role }) => ({ day, role })).map(([its, all]) => ({
    kind: "times",
    ...noVersion,
    ...its,
    llm_ms: sumOf(all, ({ llm_ms }) => llm_ms),
    tool_ms: sumOf(all, ({ tool_ms }) => tool_ms),
    ttft_ms: sumOf(all, ({ ttft_ms }) => ttft_ms),
    ttft_steps: sumOf(all, ({ ttft_steps }) => ttft_steps)
  })) satisfies Figures
})
