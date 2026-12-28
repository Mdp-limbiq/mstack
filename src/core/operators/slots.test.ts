import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { setClock } from "../../../test/support/clock.ts"
import { facturas } from "../guidance/fixtures/facturas.ts"
import { readKnown } from "../guidance/known.ts"
import { textOf } from "../guidance/template.ts"
import { Address } from "../schema/address.ts"
import { sha256 } from "../schema/hash.ts"
import { Slug } from "../schema/ids.ts"
import { Store } from "../services/store.ts"
import { askRun } from "./ask-run.ts"
import { copies, flagFor, hour, nextHour, nights, runbookFile } from "./fixtures/nights.ts"
import { askedByFlag, beganAtItsHour } from "./runs.ts"
import { operatorSlots } from "./slots.ts"

const disk = Slug.make("disk")
const layer = facturas({
  records: {
    ...runbookFile("copies"),
    ...runbookFile("disk", { schedule: null, cto: "line-cto/web" }, "1. Look at the disk.\n"),
    ...runbookFile("money", { area: "billing" })
  }
})
const slotsOf = (address: Address) => Effect.map(Effect.flatMap(readKnown(address, "operator"), operatorSlots), ({ slots }) => slots)
const nowIn = (slots: Effect.Success<ReturnType<typeof slotsOf>>) => textOf(slots.now)

describe("what an operator is told", () => {
  it.effect("says why a CTO asked for a run", () =>
    Effect.gen(function*() {
      yield* setClock()
      const by = { address: Address.make("line-cto/web"), session: "", change: undefined }
      yield* askRun({ name: disk, why: "The copy of today failed" }, by, { caller: { _tag: "Role" } } as never)
      expect(nowIn(yield* slotsOf(nights))).toContain("- `disk` is asked for now, because of this: The copy of today failed\n")
    }).pipe(Effect.provide(layer)))

  it.effect("is every runbook of its area, whole, with its CTO", () =>
    Effect.gen(function*() {
      yield* setClock()
      const slots = yield* slotsOf(nights)
      expect(slots.runbooks.map(({ cto, name, text }) => [name, cto, text].map((one) => textOf(one)))).toEqual([
        ["copies", "general-cto", "# The runbook copies\n\n1. Look at the state.\n\n## Then\n\n2. Copy it."],
        ["disk", "line-cto/web", "1. Look at the disk."]
      ])
      expect(nowIn(slots)).toBe("- You owe nothing now.\n- No unread messages.")
    }).pipe(Effect.provide(layer)))

  it.effect("says why it was woken: its hour, or the flag with what it saw", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) => beganAtItsHour(tx, nights, { runbook: copies, due_at: hour }))
      yield* flagFor(disk, "The disk is full:\n\n98% of 500 GB")
      const flag = (yield* store.row("flag", {}))!
      yield* store.transaction((tx) => askedByFlag(tx, disk, flag.at))
      const now = nowIn(yield* slotsOf(nights))
      expect(now).toContain("- `copies` is due by its hour.\n")
      expect(now).toContain("- `disk` is asked for now, because of this: The disk is full: 98% of 500 GB\n")
    }).pipe(Effect.provide(layer)))

  it.effect("says that the run before gave no report, because it may be halfway", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      yield* store.transaction((tx) => beganAtItsHour(tx, nights, { runbook: copies, due_at: hour }))
      yield* store.transaction((tx) => beganAtItsHour(tx, nights, { runbook: copies, due_at: nextHour }))
      expect(nowIn(yield* slotsOf(nights))).toContain("Its run of 03:00 gave no report: look at what it did before you begin.")
      yield* store.transaction((tx) => tx.update("runbook_run", { due_at: hour }, { state: "done", report_path: "a", report_sha256: sha256("a") }))
      expect(nowIn(yield* slotsOf(nights))).toContain("Its run of 03:00 ended well.")
    }).pipe(Effect.provide(layer)))

  it.effect("is refused for an area with no runbook", () =>
    Effect.gen(function*() {
      yield* setClock()
      expect(yield* Effect.flip(slotsOf(Address.make("operator/nobody")))).toMatchObject({ rule: "no-such-address" })
    }).pipe(Effect.provide(layer)))
})
