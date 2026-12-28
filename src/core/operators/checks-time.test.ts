import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { layerRecords } from "../../../test/support/records.ts"
import { layerStore } from "../../../test/support/store.ts"
import { defaultMstackYaml } from "../../../test/support/world.ts"
import flagDuty from "../duties/flag.ts"
import { Address } from "../schema/address.ts"
import { sha256 } from "../schema/hash.ts"
import { Time, TreeKey } from "../schema/ids.ts"
import type { Suite } from "../schema/ids.ts"
import type { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { lookAtChecksTime } from "./checks-time.ts"

// The Mondays are the 7th, the 14th, the 21st and the 28th of December of 2026
const at = (day: number, hour = "10:00") => `2026-12-${String(day).padStart(2, "0")}T${hour}:00.000Z`

const ran = (day: number, suite: Suite, ...minutes: ReadonlyArray<number>) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      Effect.forEach(minutes, (its, index) => {
        const time = Time.make(at(day))
        return tx.insert("check_result", {
          tree_key: TreeKey.make(sha256(`${day}`)), suite, attempt: index + 1, asked_by: Address.make("general-cto"), state: "passed", exit_code: 0, log_path: null, seconds: its * 60, started_at: time, ended_at: time
        })
      }, { discard: true })))

const lookOn = (day: number, hour?: string) => Effect.andThen(setClock(at(day, hour)), lookAtChecksTime)
const kept = Effect.flatMap(Store, (store) => Effect.map(store.rows("event", { kind: "check.week" }, { order: ["seq"] }), (all) => all.map(({ at, data }) => [at, data])))
/** The duties of a flag that hold now, with what each one says. */
const owed = Effect.gen(function*() {
  const store = yield* Store
  const all = yield* flagDuty.owes as Effect.Effect<ReadonlyArray<{ readonly address: Address; readonly subject: string }>, unknown, Records | Store>
  const flags = yield* store.rows("flag", { state: "open" }, { order: ["at", "id"] })
  const texts = yield* Effect.forEach(flags, ({ text_path, text_sha256 }) => store.readText({ path: text_path, sha256: text_sha256 }))
  return all.map(({ address, subject }, index) => ({ address, subject, text: texts[index] }))
})
const sent = Effect.flatMap(Store, (store) => store.rows("outbox"))

const layer = (target?: number) =>
  Layer.provideMerge(layerRecords({ mstackYaml: target === undefined ? {} : { checks: { ...defaultMstackYaml.checks, target_minutes: target } } }), layerStore)

describe("once a week, the time of the checks", () => {
  it.effect("under the target is kept, and nobody is told", () =>
    Effect.gen(function*() {
      yield* ran(15, "full", 4.5, 0.5, 3, 1, 50, 2, 3.5, 1.5, 4, 2.5)
      yield* ran(16, "quick", 0.2, 0.9, 0.4, 0.1, 0.6, 0.3, 0.8, 0.5, 7, 0.7)
      yield* lookOn(21, "00:10")
      yield* ran(21, "full", 40)
      yield* lookOn(21, "00:40")
      yield* lookOn(27)
      expect(yield* kept).toEqual([[at(21, "00:10"), { full_p90: 270, quick_p90: 54 }]])
      expect(yield* sent).toEqual([])
    }).pipe(Effect.provide(layer())))

  it.effect("over the target is one duty of the general CTO with the figures, and no second one while it is open", () =>
    Effect.gen(function*() {
      const store = yield* Store
      yield* ran(8, "full", 4)
      yield* lookOn(14)
      // Half of the runs took three minutes or less
      yield* ran(15, "full", 1, 1, 2, 2, 3, 4, 4, 4, 6, 50)
      yield* ran(16, "quick", 1.5)
      yield* lookOn(21)
      const duties = yield* owed
      expect(duties).toEqual([{ address: "general-cto", subject: "checks-time", text: expect.stringContaining("target of 5 minutes") }])
      expect(duties[0]!.text).toContain("full, 6.0 minutes; quick, 1.5 minutes")
      expect(duties[0]!.text).toContain("The week before: full, 4.0 minutes; quick, no runs")
      yield* ran(22, "full", 7)
      yield* lookOn(28)
      expect(yield* kept).toHaveLength(3)
      expect(yield* owed).toEqual(duties)
      expect(yield* sent).toHaveLength(1)
      yield* store.transaction((tx) => tx.update("flag", { state: "open" }, { state: "settled", settled_by: Address.make("general-cto") }))
      expect(yield* owed).toEqual([])
    }).pipe(Effect.provide(layer())))

  it.effect("goes by the target of the project, and a week with no runs has no figure", () =>
    Effect.gen(function*() {
      yield* lookOn(14)
      yield* ran(15, "full", 6)
      yield* lookOn(21)
      expect(yield* kept).toEqual([[at(21), { full_p90: 360, quick_p90: null }]])
      expect(yield* sent).toEqual([])
    }).pipe(Effect.provide(layer(10))))
})
