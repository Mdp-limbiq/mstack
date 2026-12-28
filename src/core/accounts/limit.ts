import { Time } from "../schema/ids.ts"
import type { RequestLimit } from "../schema/records/request.ts"
import type { AccountWindowRow } from "../schema/tables/index.ts"

// Whether the limit that the owner put in a request holds now.

const minute = 60_000
const wholeDay = 24 * 60
/** With a reading older than this nobody knows how much of the week is used. */
export const oldAfter = 60 * minute

const timeAt = (millis: number) => Time.make(new Date(millis).toISOString())

const minutesOf = (hour: string) => Number(hour.slice(0, 2)) * 60 + Number(hour.slice(3))
const localMinutes = (millis: number, timeZone: string) =>
  minutesOf(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(millis))

/** The next moment when it is that hour there. On the day when the clocks change, it is found again from close by. */
const nextAt = (hour: string, timeZone: string, now: number) => {
  const wanted = minutesOf(hour)
  const start = Math.floor(now / minute) * minute
  const first = start + ((wanted - localMinutes(start, timeZone) + wholeDay) % wholeDay || wholeDay) * minute
  const off = wanted - localMinutes(first, timeZone)
  const near = off > wholeDay / 2 ? off - wholeDay : off < -wholeDay / 2 ? off + wholeDay : off
  const second = first + near * minute
  // An hour that does not exist that day is over when the clock jumped it
  return second > now && localMinutes(second, timeZone) === wanted ? second : first
}

/** Between the two hours: when the second one comes. */
export const quietUntil = ({ not_between, time_zone }: Pick<RequestLimit, "not_between" | "time_zone">, now: number): Time | undefined => {
  if (not_between === null) return undefined
  const [from, to] = not_between
  const [first, last, at] = [minutesOf(from), minutesOf(to), localMinutes(now, time_zone)]
  const isInside = first < last ? at >= first && at < last : at >= first || at < last
  return isInside ? timeAt(nextAt(to, time_zone, now)) : undefined
}

const weekMinutes = 7 * wholeDay
const isRead = ({ source }: AccountWindowRow) => source !== "counted"
export const weekOf = (windows: ReadonlyArray<AccountWindowRow>): AccountWindowRow | undefined =>
  windows.find((one) => isRead(one) && one.minutes === weekMinutes)

export type Share =
  /** The work may use it. */
  | { readonly _tag: "Free" }
  | { readonly _tag: "Reached"; readonly until: Time | undefined }
  /** Nobody read it in the last hour, so nobody knows. */
  | { readonly _tag: "NotRead"; readonly since: Time | undefined; readonly why: string | undefined }

const free: Share = { _tag: "Free" }

/**
 * The part of the week that is used, whoever used it, against the most that the owner said. A week that ended is over
 * although nobody read the new one yet: the hour of its reset counts as a reading.
 */
export const shareNow = (most: number, windows: ReadonlyArray<AccountWindowRow>, now: number): Share => {
  const week = weekOf(windows)
  if (week === undefined) {
    const others = windows.filter(isRead)
    // An amount is not a part of any time
    const timed = others.filter(({ amount }) => amount === null)
    const isFresh = timed.length > 0 && timed.every(({ error, minutes, read_at }) => error === null && minutes !== null && read_at !== null && now - Date.parse(read_at) <= oldAfter)
    // It was read, and it has no week: nothing of it is used
    return isFresh ? free : { _tag: "NotRead", since: others[0]?.read_at ?? undefined, why: others[0]?.error ?? undefined }
  }
  const { error, read_at, resets_at, used_percent } = week
  const restarted = resets_at !== null && Date.parse(resets_at) <= now
  const known = Math.max(read_at === null ? -Infinity : Date.parse(read_at), restarted ? Date.parse(resets_at) : -Infinity)
  if (now - known > oldAfter || (!restarted && used_percent === null)) return { _tag: "NotRead", since: read_at ?? undefined, why: error ?? undefined }
  return restarted || used_percent! < most ? free : { _tag: "Reached", until: resets_at ?? undefined }
}

/** The hour that a plan gives when the refusal had none. It may be of another limit, so it is said as the plan's. */
export const planHour = (windows: ReadonlyArray<AccountWindowRow>, now: number): Time | undefined =>
  windows
    .filter((one) => isRead(one) && one.used_percent !== null && one.used_percent >= 100 && one.resets_at !== null && Date.parse(one.resets_at) > now)
    .map(({ resets_at }) => resets_at!)
    .sort()
    .at(-1)
