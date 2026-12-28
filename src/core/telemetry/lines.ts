import { Day, Time } from "../schema/ids.ts"
import type { DigestLine } from "../schema/telemetry.ts"

// What all the kinds of line share. A day is of UTC, as the hours of the store and the days of `events --stats`.

type Without<L, K extends PropertyKey> = L extends unknown ? Omit<L, K> : never
/** A line before it says of which project it is: only `index.ts` knows the hash. */
export type Figure = Without<DigestLine, "project">
export type Figures = ReadonlyArray<Figure>

/** What comes from a table that does not keep which version of mstack wrote it. */
export const noVersion = { version: null } as const

export const dayAt = (at: string): Day => Day.make(at.slice(0, 10))

// The years that a day has room for
const firstMillis = Date.parse("0000-01-01T00:00:00.000Z")
const lastMillis = Date.parse("9999-12-31T23:59:59.999Z")

/** Of a number that mstack did not write. Undefined when it is of no day that can be written. */
export const dayOfMillis = (millis: number): Day | undefined =>
  millis >= firstMillis && millis <= lastMillis ? dayAt(new Date(millis).toISOString()) : undefined

/** For `after`, that does not take the hour that it names. The first day of all has no hour before it. */
export const beforeDay = (day: Day): Time => Time.make(new Date(Math.max(firstMillis, Date.parse(`${day}T00:00:00.000Z`) - 1)).toISOString())

/** The ones that say the same in what `of` gives, together, with what they say. */
export const together = <A, K extends object>(all: ReadonlyArray<A>, of: (one: A) => K): ReadonlyArray<readonly [K, ReadonlyArray<A>]> =>
  [...Map.groupBy(all, (one) => JSON.stringify(of(one))).values()].map((its) => [of(its[0]!), its])

export const sumOf = <A>(all: ReadonlyArray<A>, of: (one: A) => number): number => all.reduce((sum, one) => sum + of(one), 0)

/** One that was there, and not a number between two of them. */
export const percentile = (all: ReadonlyArray<number>, part: number): number =>
  all.toSorted((a, b) => a - b)[Math.max(0, Math.ceil(all.length * part) - 1)]!

export const percentileIfAny = (all: ReadonlyArray<number>, part: number): number | null => all.length === 0 ? null : percentile(all, part)

export const rounded = (value: number, digits: number): number => Number(value.toFixed(digits))
