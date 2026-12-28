import { Effect } from "effect"
import { dutyMessageId, parseDutyId } from "../schema/duties.ts"
import type { DutyKind } from "../schema/duties.ts"
import type { Day, Uuid } from "../schema/ids.ts"
import type { DutyStateRow } from "../schema/tables/index.ts"
import { Store } from "../services/store.ts"
import { settings } from "../settings.ts"
import { beforeDay, dayAt, noVersion, sumOf, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

/** More roles than there are one above the other. */
const mostTimesUp = 10

/**
 * The ids of the messages that said that a duty passed up. The event has only the id, and the id is made of the duty. The
 * attempts between two times up are of the role above, that gets the same kind of message for each one.
 */
const idsOf = ({ duty, given, revision }: DutyStateRow, mostAttempts: number): ReadonlyArray<Uuid> =>
  Array.from({ length: given + 1 }, (_, time) => time).flatMap((time) =>
    Array.from({ length: mostTimesUp }, (_, up) => dutyMessageId({ duty, revision, given: time, attempt: (up + 1) * mostAttempts })))

const passedUp = Effect.fnUntraced(function*(since: Day, rows: ReadonlyArray<DutyStateRow>) {
  const { attempts } = (yield* settings).duties
  const events = yield* (yield* Store).rows("event", { kind: "duty.escalated", at: { after: beforeDay(since) } })
  const subjects = new Set(events.map(({ subject }) => subject))
  const kinds = new Map(rows.flatMap((row) => {
    const { kind, subject } = parseDutyId(row.duty)
    return subjects.has(subject) ? idsOf(row, attempts).map((id) => [id as string, kind] as const) : []
  }))
  return events.flatMap(({ at, data }) => {
    const duty = kinds.get((data as { readonly message?: string } | null)?.message ?? "")
    return duty === undefined ? [] : [{ day: dayAt(at), duty, passed_up: 1, given_again: 0 }]
  })
})

interface Moved {
  readonly day: Day
  readonly duty: DutyKind
  readonly passed_up: number
  readonly given_again: number
}

/** `given` has no hour of each time: all of them are on the day of the last one, that is when `since` starts again. */
export const dutyFigures = Effect.fnUntraced(function*(since: Day) {
  const rows = yield* (yield* Store).rows("duty_state")
  const again = rows.filter((row) => row.given > 0 && dayAt(row.since) >= since)
    .map((row): Moved => ({ day: dayAt(row.since), duty: parseDutyId(row.duty).kind, passed_up: 0, given_again: row.given }))
  return together<Moved, Pick<Moved, "day" | "duty">>([...yield* passedUp(since, rows), ...again], ({ day, duty }) => ({ day, duty })).map(([its, all]) => ({
    kind: "duties",
    ...noVersion,
    ...its,
    passed_up: sumOf(all, ({ passed_up }) => passed_up),
    given_again: sumOf(all, ({ given_again }) => given_again)
  })) satisfies Figures
})
