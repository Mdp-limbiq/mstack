import { Clock, Effect } from "effect"
import type { Duration } from "effect"
import { TestClock } from "effect/testing"

// `it.effect` gives each test a clock that does not move by itself. What waits with Effect ends when the test moves it.
// What waits for a program, a file or the network does not look at it: those tests wait for the event.

/** A Wednesday at noon in UTC, so no test depends on the day when it runs. */
export const someDay = "2026-12-23T12:00:00.000Z"

export const setClock = (at: string = someDay) => TestClock.setTime(Date.parse(at))

/** Moves the clock, and gives the hour that it is then. Everything that was due in between has run. */
export const pass = (time: Duration.Input) => Effect.andThen(TestClock.adjust(time), now)

/** ISO 8601 in UTC, as the state, the events and the messages have it. */
export const now = Effect.map(Clock.currentTimeMillis, (millis) => new Date(millis).toISOString())
