import { Effect } from "effect"
import { callsOf, logsOf } from "../capabilities/log.ts"
import type { Day } from "../schema/ids.ts"
import { inList } from "../schema/telemetry.ts"
import type { DigestLines } from "../schema/telemetry.ts"
import { Store } from "../services/store.ts"
import { dayOfMillis, noVersion, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

/** Count each opening once, keeping the digest's `row` field for the guide id. */
export const guideFigures = Effect.fnUntraced(function*(since: Day, { capabilities }: DigestLines) {
  const store = yield* Store
  const logs = yield* logsOf
  const from = Date.parse(`${since}T00:00:00.000Z`)
  const opened = yield* Effect.forEach(yield* store.rows("session"), Effect.fnUntraced(function*({ dsh_session }) {
    const log = dsh_session === null ? undefined : logs.get(dsh_session)
    if (log === undefined) return []
    return (yield* callsOf(log, from)).flatMap(({ at, skill }) => {
      const day = dayOfMillis(at)
      if (skill === undefined || day === undefined) return []
      return [{ day, row: inList(capabilities.fields.row, skill) }]
    })
  }))
  return together(opened.flat(), (one) => one)
    .map(([its, times]) => ({ kind: "capabilities", ...noVersion, ...its, opened: times.length })) satisfies Figures
})
