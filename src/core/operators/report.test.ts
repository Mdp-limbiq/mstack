import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { layerRecords } from "../../../test/support/records.ts"
import { layerStore } from "../../../test/support/store.ts"
import program from "../../programs/runbook.ts"
import { contracts } from "../program/contracts/index.ts"
import { Place } from "../program/place.ts"
import { runTool, toolsOfRole } from "../program/tool.ts"
import { Address } from "../schema/address.ts"
import { Uuid } from "../schema/ids.ts"
import type { Slug } from "../schema/ids.ts"
import { Store } from "../services/store.ts"
import { subjectOfRunbook } from "./flags.ts"
import { copies, hour, nextHour, nights, runbookFile, runsNow, session, working } from "./fixtures/nights.ts"
import { beganAtItsHour } from "./runs.ts"

const asks = (given: object, address = "general-cto") =>
  runTool(program, { word: "run", given, caller: { _tag: "Role", role: address.split("/")[0], address, session, change: undefined } } as never)

const whole = { text: "The state is `ready`. Copied it: 3 files" }

const layer = Layer.mergeAll(
  layerStore,
  layerRecords({ files: { ...runbookFile("copies"), ...runbookFile("money", { area: "billing", cto: "line-cto/web" }) } }),
  Layer.mock(Place)({ folder: "/p", mstackHome: "/h", env: {}, project: Effect.succeed({ name: "facturas", path: "/p" } as never) })
)

const isFilled = toolsOfRole(contracts, "operator").find((one) => one.name === "runbook_report")!.filled.includes("name")

const report = (given: object, { address = nights, name = "copies", requestId }: { readonly address?: Address; readonly name?: string; readonly requestId?: Uuid } = {}) =>
  runTool(program, {
    word: "report",
    ...(isFilled ? { given, filled: { name } } : { given: { name, ...given } }),
    caller: { _tag: "Role", role: "operator", address, session, change: undefined },
    ...(requestId === undefined ? {} : { requestId })
  } as never)

const begins = (due_at = hour, runbook: Slug = copies) => Effect.flatMap(Store, (store) => store.transaction((tx) => beganAtItsHour(tx, nights, { runbook, due_at })))
const sent = Effect.flatMap(Store, (store) => store.rows("outbox", { from_address: nights }))
const textIn = ({ body_path, body_sha256 }: { readonly body_path: string; readonly body_sha256: string }) =>
  Effect.flatMap(Store, (store) => store.readText({ path: body_path, sha256: body_sha256 as never }))

describe("the report of a run", () => {
  it.effect("ends it, is kept whole, and waits for the next turn of its CTO", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      const { code, text } = yield* report(whole)
      expect([code, text]).toEqual([0, expect.stringMatching(/^general-cto has the report, [0-9a-f-]{36}\. If no other run is due, end your turn\./)])
      expect(yield* runsNow).toEqual([{ runbook: copies, due_at: hour, state: "done", session }])
      const [message, ...others] = yield* sent
      expect(others).toEqual([])
      expect(message).toMatchObject({ kind: "reply", address: "general-cto", subject: copies, wakes: "no" })
      const said = yield* textIn(message!)
      expect(said).toContain("The state is `ready`. Copied it: 3 files")
      const run = yield* (yield* Store).row("runbook_run", { runbook: copies })
      expect((yield* textIn({ body_path: run!.report_path!, body_sha256: run!.report_sha256! })).trim()).toBe(said.trim())
    }).pipe(Effect.provide(layer)))

  it.effect("of one that stopped asks its CTO, that is woken", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      expect((yield* report({ text: "The copy is not done", stopped: "The state is `locked`, and the runbook expects `ready`" })).code).toBe(0)
      expect(yield* runsNow).toMatchObject([{ state: "stopped" }])
      const [message] = yield* sent
      expect(message).toMatchObject({ kind: "question", address: "general-cto", wakes: "yes" })
      expect(yield* textIn(message!)).toContain("**What stopped it**\nThe state is `locked`, and the runbook expects `ready`")
    }).pipe(Effect.provide(layer)))

  it.effect("that came before dsh said its hour waits for it", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      const waits = yield* Effect.forkChild(report(whole), { startImmediately: true })
      yield* begins()
      expect((yield* Fiber.join(waits)).code).toBe(0)
      expect(yield* runsNow).toMatchObject([{ state: "done" }])
    }).pipe(Effect.provide(layer)))

  it.effect("called twice for the same thing is one, with the same words", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      const requestId = Uuid.make("44444444-0000-4000-8000-000000000000")
      const first = yield* report(whole, { requestId })
      expect(yield* report(whole, { requestId })).toEqual(first)
      expect(yield* sent).toHaveLength(1)
    }).pipe(Effect.provide(layer)))

  it.effect("that does not fit in a message is cut there, and whole in its file", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      const text = Array.from({ length: 200 }, (_, at) => `The file ${at} is there, and it has what it had the night before`).join("\n")
      expect((yield* report({ text })).code).toBe(0)
      const said = yield* textIn((yield* sent)[0]!)
      expect(said.length).toBeLessThanOrEqual(8000)
      expect(said).toContain("It does not fit in a message")
      const run = yield* (yield* Store).row("runbook_run", { runbook: copies })
      expect(yield* textIn({ body_path: run!.report_path!, body_sha256: run!.report_sha256! })).toContain("The file 199")
    }).pipe(Effect.provide(layer)))
})

describe("a report is refused", () => {
  const changesNothing = Effect.gen(function*() {
    expect(yield* runsNow).toMatchObject([{ state: "running" }])
    expect(yield* sent).toEqual([])
  })

  it.effect("with `no-key` when it shows one, that is not left on the disk", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      const store = yield* Store
      const kept: Array<string> = []
      const seen = Store.of({ ...store, keepText: (text) => Effect.suspend(() => (kept.push(text), store.keepText(text))) })
      const reports = (text: string) => report({ text }).pipe(Effect.provideService(Store, seen))
      const { code, text } = yield* reports(`password: ${"a1b2".repeat(4)}`)
      expect([code, text]).toEqual([1, expect.stringContaining("refused: no-key")])
      expect(kept).toEqual([])
      yield* changesNothing
      yield* reports("a name")
      expect(kept).not.toEqual([])
    }).pipe(Effect.provide(layer)))

  it.effect("with `not-your-run` when the runbook is of another area, or is not there", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      for (const [options, says] of [
        [{ name: "money" }, "is of operator/billing"],
        [{ name: "nothing" }, "there is no runbook `nothing`"],
        [{ address: Address.make("operator/billing") }, "is of operator/nights"]
      ] as const) {
        const { code, text } = yield* report(whole, options)
        expect([code, text]).toEqual([1, expect.stringContaining("refused: not-your-run")])
        expect(text).toContain(says)
      }
      yield* changesNothing
    }).pipe(Effect.provide(layer)))

  it.effect("with `not-your-run` when no run waits for one: it was reported, or it never began", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* working
      yield* begins()
      expect((yield* report(whole)).code).toBe(0)
      const again = yield* Effect.forkChild(report(whole), { startImmediately: true })
      yield* pass("15 seconds")
      expect(yield* Fiber.join(again)).toMatchObject({ code: 1, text: expect.stringContaining("no run of `copies` waits for a report") })
      expect(yield* sent).toHaveLength(1)
      // The next one is another run
      yield* begins(nextHour)
      expect((yield* report(whole)).code).toBe(0)
    }).pipe(Effect.provide(layer)))
})

describe("a CTO that asks for a run", () => {
  it.effect("of a runbook with no hours gets one, with why in what its operator reads, and nobody owes a flag", () =>
    Effect.gen(function*() {
      yield* setClock()
      const store = yield* Store
      const { code } = yield* asks({ name: "money", why: "The bill of today is twice the one of yesterday" }, "line-cto/web")
      expect(code).toBe(0)
      expect(yield* runsNow).toMatchObject([{ runbook: "money", state: "due", session: null }])
      expect(yield* store.rows("flag", { state: "open" })).toEqual([])
      expect(yield* store.rows("outbox", {})).toEqual([])
      // What slots.test.ts looks for beside a run: a flag of the same moment
      expect(yield* store.row("flag", {})).toMatchObject({ subject: subjectOfRunbook("money" as Slug), state: "settled", settled_by: "line-cto/web", at: (yield* runsNow)[0]!.due_at })
    }).pipe(Effect.provide(layer)))

  it.effect("is refused with no reason, for one of another CTO, for one that is not there, with a key, and while a run goes on", () =>
    Effect.gen(function*() {
      yield* setClock()
      const said = Effect.fnUntraced(function*(given: object, address?: string) {
        const { code, text } = yield* asks(given, address)
        return [code, text]
      })
      expect(yield* said({ name: "copies", why: " " })).toEqual([1, expect.stringContaining("empty-text")])
      expect(yield* said({ name: "copies", why: "Now" }, "line-cto/web")).toEqual([1, expect.stringContaining("not-your-line")])
      expect(yield* said({ name: "nothing", why: "Now" })).toEqual([1, expect.stringContaining("no-such-runbook")])
      expect(yield* said({ name: "copies", why: `The key sk-ant-api03-${"a".repeat(40)}` })).toEqual([1, expect.stringContaining("no-key")])
      expect(yield* runsNow).toEqual([])
      expect((yield* said({ name: "copies", why: "Now" }))[0]).toBe(0)
      expect(yield* said({ name: "copies", why: "Again" })).toEqual([1, expect.stringContaining("run-open")])
      expect(yield* runsNow).toHaveLength(1)
    }).pipe(Effect.provide(layer)))
})
