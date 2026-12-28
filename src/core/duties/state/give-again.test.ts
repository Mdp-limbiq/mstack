import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock, someDay } from "../../../../test/support/clock.ts"
import { layerStore } from "../../../../test/support/store.ts"
import { Address } from "../../schema/address.ts"
import { DutyId } from "../../schema/duties.ts"
import { sha256 } from "../../schema/hash.ts"
import type { DutyStateRow } from "../../schema/tables/index.ts"
import { Store } from "../../services/store.ts"
import { giveAgain } from "./give-again.ts"

const duty = DutyId.make("write:late:writer/late")
const cto = Address.make("line-cto/web")

it.effect("a duty that passed up starts again, once, and its wait is an event", () =>
  Effect.gen(function*() {
    yield* setClock()
    const store = yield* Store
    const row = { duty, since: someDay, given: 1, attempt: 3, waits_for: "cto", waits_since: someDay, passed_to: cto }
    const now = { ...row, revision: sha256("now") } as DutyStateRow
    const before = { ...row, revision: sha256("before"), waits_for: null, waits_since: null, passed_to: null } as DutyStateRow
    yield* store.transaction((tx) => Effect.all([tx.insert("duty_state", now), tx.insert("duty_state", before)]))
    yield* pass("1 minute")
    const give = store.transaction((tx) => giveAgain(tx, duty))
    yield* give
    const given = { ...now, given: 2, attempt: 0, waits_for: null, waits_since: null, passed_to: null, since: "2026-12-23T12:01:00.000Z" }
    expect(yield* store.row("duty_state", { revision: now.revision })).toEqual(given)
    expect(yield* store.row("duty_state", { revision: before.revision })).toEqual(before)
    yield* pass("1 minute")
    yield* give
    expect(yield* store.row("duty_state", { revision: now.revision })).toEqual(given)
    expect((yield* store.rows("event")).map(({ data, kind }) => [kind, data])).toEqual([
      ["duty.waited", { duty, role: "writer", waits_for: "cto", seconds: 60 }]
    ])
  }).pipe(Effect.provide(layerStore)))

it.effect("a duty with no row is nothing to do", () =>
  Effect.gen(function*() {
    const store = yield* Store
    yield* store.transaction((tx) => giveAgain(tx, duty))
    expect(yield* store.rows("duty_state")).toEqual([])
    expect(yield* store.rows("event")).toEqual([])
  }).pipe(Effect.provide(layerStore)))
