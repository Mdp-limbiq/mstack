import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { Store } from "../../core/services/store.ts"
import type { UsePurpose } from "../../core/schema/tables/index.ts"
import { keepEvent } from "./fibers/turns.ts"
import { arrives, cto, world } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"

const tokens = (one: number, cached = 0, written = 0, out = 0) => ({ in: one, cached, written, out })

it.effect("what a session used is one row for each purpose of a turn, and what comes later is added to its last one", () =>
  Effect.gen(function*() {
    yield* setClock()
    yield* arrives("The request is confirmed")
    yield* giveAll
    const store = yield* Store
    const { id: session, tokens: before } = (yield* store.row("session", { address: cto }))!
    const used = (purpose: UsePurpose, its = tokens(1), searches = 0) => keepEvent({ session, _tag: "Used", purpose, tokens: its, searches })
    yield* keepEvent({ session, _tag: "TurnStarted", turn: 4 })
    yield* keepEvent({ session, _tag: "TurnEnded", turn: 4, end: { _tag: "Ended" }, tokens: tokens(10, 20, 30, 40) })
    const { at } = (yield* store.row("usage", { session, purpose: "turn" }))!
    yield* pass("1 minute")
    yield* used("scout", tokens(1, 2, 3, 4))
    yield* used("scout", tokens(1, 2, 3, 4))
    yield* used("search", tokens(5), 2)
    yield* used("search", tokens(5), 1)
    yield* used("turn")
    const rows = yield* store.rows("usage", { session }, { order: ["purpose"] })
    expect(rows.map((one) => [one.purpose, one.turn, one.tokens_in, one.tokens_cached, one.tokens_written, one.tokens_out, one.searches])).toEqual([
      ["scout", 4, 2, 4, 6, 8, 0],
      ["search", 4, 10, 0, 0, 0, 3],
      ["turn", 4, 11, 20, 30, 40, 0]
    ])
    expect(rows.at(-1)).toMatchObject({ at, role: "general-cto", account: "main" })
    // What was written in the cache was read too. Only the ones of the session itself make it longer
    expect((yield* store.row("session", { id: session }))?.tokens).toBe(before + 80)
    // Of a session that this project does not have
    yield* keepEvent({ session: "00000000-0000-4000-8000-000000000009" as never, _tag: "Used", purpose: "turn", tokens: tokens(1), searches: 0 })
    expect(yield* store.rows("usage")).toHaveLength(3)
  }).pipe(Effect.provide(world({ opens: true }).layer)))
