import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Queue, Stream } from "effect"
import { pass as time, setClock } from "../../../test/support/clock.ts"
import { defaultProject, startingRecords } from "../../../test/support/world.ts"
import { layerDuties } from "../../core/duties/index.ts"
import { copies, flagFor, hour, nextHour, nights, runbookFile, runsNow } from "../../core/operators/fixtures/nights.ts"
import { reportRun } from "../../core/operators/report.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Slug } from "../../core/schema/ids.ts"
import type { Time, Uuid } from "../../core/schema/ids.ts"
import { Duties } from "../../core/services/duties.ts"
import { Schedules } from "../../core/services/host.ts"
import type { ScheduledTask } from "../../core/services/host.ts"
import { Admission } from "../../core/services/admission.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { AtWork } from "./at-work.ts"
import runbooks, { began, nothingKept, pass } from "./fibers/runbooks.ts"
import { keepEvent } from "./fibers/turns.ts"
import { layerUnused, turnEnds, world } from "./fixtures/world.ts"
import { giveAll } from "./give.ts"
import { choiceOf, sessionOf } from "./session-of.ts"

const row = { model: "model-a", effort: "high", pool: "main" } as const
const withOperator = startingRecords({ roles: { ...defaultProject.roles, operator: row } })

/** The supervisor with its real duties, and a dsh that keeps the hours and opens a session for each, as the real one. */
const office = (files: Readonly<Record<string, string>>) => {
  const its = world({ opens: true, records: { files: { ...withOperator, ...files } } })
  const set: Array<ReadonlyArray<ScheduledTask>> = []
  const fails = { now: false }
  const hours = Effect.runSync(Queue.unbounded<{ readonly runbook: Slug; readonly due_at: Time }>())
  const base = Layer.merge(layerUnused, its.layer)
  const duties = layerDuties.pipe(Layer.provide(base), Layer.provide(Layer.mock(Admission)({ roomForChange: Effect.succeed(true) })))
  const schedules = Layer.mock(Schedules)({
    set: (tasks) =>
      Effect.gen(function*() {
        if (fails.now) return yield* new Unavailable({ needs: "the runbooks that have an hour", says: "no account" })
        set.push(tasks)
        yield* Effect.forEach(tasks, ({ address }) => Effect.flatMap(choiceOf(address), (choice) => sessionOf(address, choice)))
      }).pipe(Effect.mapError((error) => new Unavailable({ needs: "hours", says: error.message })), Effect.provide(base)) as never,
    due: Stream.fromQueue(hours)
  })
  return { ...its, set, failing: fails, hours, layer: Layer.mergeAll(base, duties, schedules) }
}

const sessionNow = Effect.flatMap(Store, (store) => store.row("session", { address: nights, state: { not: "ended" } }))
/** dsh wakes it by itself. */
const dshBegins = Effect.gen(function*() {
  const session = (yield* sessionNow)!
  yield* keepEvent({ session: session.id, _tag: "TurnStarted", turn: 1 })
  return session.id
})
const inboxNow = Effect.flatMap(Store, (store) =>
  Effect.map(store.rows("inbox", { address: nights }, { order: ["at"] }), (rows) => rows.map(({ attempts, given_to, kind, state }) => ({ attempts, given_to, kind, state }))))
const owedNow = Effect.flatMap(Duties, ({ now }) => Effect.map(now, (all) => all.filter(({ kind }) => kind === "operate")))
const travels = Effect.gen(function*() {
  const store = yield* Store
  for (const { body_path, body_sha256, from_address, kind, message, reply_to, subject, wakes } of yield* store.rows("outbox", { address: nights })) {
    if ((yield* store.row("inbox", { message, address: nights })) !== undefined) continue
    yield* store.transaction((tx) =>
      tx.insert("inbox", { message, address: nights, kind, subject, from_address, reply_to, wakes, state: "waiting", given_to: null, attempts: 0, body_path, body_sha256, at: tx.at }))
  }
})
const reports = (session: Uuid, name = copies) =>
  reportRun({ name, text: "Copied: 3 files" }, { address: nights, session, change: undefined }, {} as never)

describe("the hours of the runbooks", () => {
  it.effect("are the ones of the records, set again only when something of them is another one", () => {
    const { layer, set } = office({ ...runbookFile("copies"), ...runbookFile("disk", { schedule: null }), ...runbookFile("money", { area: "billing" }) })
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* pass(kept)
      expect(set).toEqual([[
        { runbook: "copies", address: nights, cron: "0 3 * * *", time_zone: "UTC" },
        { runbook: "money", address: "operator/billing", cron: "0 3 * * *", time_zone: "UTC" }
      ]])
      yield* pass(kept)
      expect(set).toHaveLength(1)
      // A task is for one session: with another one it is another task
      const session = (yield* sessionNow)!
      yield* (yield* Store).transaction((tx) => tx.update("session", { id: session.id }, { state: "ended" }))
      yield* pass(kept)
      yield* pass(kept)
      expect(set).toHaveLength(2)
    }).pipe(Effect.provide(layer))
  })

  it.effect("that cannot be set are a flag for the general CTO, and are tried again", () => {
    const { failing, layer, set } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      failing.now = true
      yield* pass(kept)
      yield* pass(kept)
      const store = yield* Store
      expect(yield* store.rows("flag", { subject: "runbooks" })).toHaveLength(1)
      expect(yield* store.rows("outbox", { kind: "flag", address: "general-cto" as never })).toHaveLength(1)
      failing.now = false
      yield* pass(kept)
      expect(set).toHaveLength(0)
      yield* time("10 seconds")
      yield* pass(kept)
      expect(set).toHaveLength(1)
    }).pipe(Effect.provide(layer))
  })
})

describe("a runbook at its hour", () => {
  it.effect("is a run of the session that dsh woke, that nobody wakes again", () => {
    const { asked, layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* pass(nothingKept())
      const session = yield* dshBegins
      yield* began({ runbook: copies, due_at: hour })
      expect(yield* runsNow).toEqual([{ runbook: copies, due_at: hour, state: "running", session }])
      expect(yield* inboxNow).toEqual([{ kind: "duty", state: "given", given_to: session, attempts: 0 }])
      expect(yield* owedNow).toMatchObject([{ address: nights, subject: "copies", attempt: 0, says: expect.stringContaining("`runbook_report`") }])
      // dsh says its last hour again after a start
      yield* began({ runbook: copies, due_at: hour })
      yield* reports(session)
      yield* turnEnds(nights, { _tag: "Ended" })
      yield* giveAll
      yield* giveAll
      expect(yield* owedNow).toEqual([])
      expect(asked).toEqual(["open"])
      expect(yield* runsNow).toMatchObject([{ state: "done" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("that ends with no report is reminded, and passes up to the general CTO after three", () => {
    const { goals, layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* pass(nothingKept())
      const session = yield* dshBegins
      yield* began({ runbook: copies, due_at: hour })
      yield* turnEnds(nights, { _tag: "Ended" })
      expect(yield* owedNow).toMatchObject([{ attempt: 1 }])
      yield* giveAll
      expect(goals.get(session)).toMatchObject({ rounds: 2, text: expect.stringContaining("the run of the runbook `copies`") })
      yield* turnEnds(nights, { _tag: "Ended" })
      yield* keepEvent({ session, _tag: "TurnStarted", turn: 3 })
      yield* turnEnds(nights, { _tag: "Ended" })
      expect(yield* owedNow).toMatchObject([{ attempt: 3, passed_to: "general-cto", waits_for: "cto" }])
      expect(yield* (yield* Store).rows("outbox", { kind: "duty.escalated" })).toMatchObject([{ address: "general-cto", subject: "copies" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("whose turn was cut is given again, with a word to look first", () => {
    const { asked, layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* pass(nothingKept())
      yield* dshBegins
      yield* began({ runbook: copies, due_at: hour })
      yield* turnEnds(nights, { _tag: "Cut" } as never)
      yield* time("1 hour")
      yield* giveAll
      expect(asked).toEqual(["open", expect.stringContaining("This is not new: it was given before, in a turn that was cut. Look at what was done")])
      expect(asked[1]).toContain("You owe the run of the runbook `copies`")
      expect(yield* runsNow).toMatchObject([{ state: "running" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("known only after its turn ended is given again too", () => {
    const { asked, layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* pass(kept)
      yield* dshBegins
      yield* turnEnds(nights, { _tag: "Ended" })
      yield* began({ runbook: copies, due_at: hour })
      expect(yield* runsNow).toMatchObject([{ state: "due", session: null }])
      yield* giveAll
      expect(asked).toHaveLength(2)
      yield* pass(kept)
      expect(yield* runsNow).toMatchObject([{ state: "running", session: (yield* sessionNow)!.id }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("ends the run before it, that gave no report", () => {
    const { layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* pass(nothingKept())
      const session = yield* dshBegins
      yield* began({ runbook: copies, due_at: hour })
      yield* began({ runbook: copies, due_at: nextHour })
      expect(yield* runsNow).toMatchObject([{ due_at: hour, state: "stopped" }, { due_at: nextHour, state: "running" }])
      expect(yield* owedNow).toHaveLength(1)
      yield* reports(session)
      expect(yield* runsNow).toMatchObject([{ due_at: hour, state: "stopped" }, { due_at: nextHour, state: "done" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("that nobody has any more is no run", () => {
    const { layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* began({ runbook: Slug.make("gone"), due_at: hour })
      expect(yield* runsNow).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("comes from dsh to the fiber", () => {
    const { hours, layer, set } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      yield* Effect.forkScoped(runbooks.run)
      const store = yield* Store
      yield* store.waitFor(Effect.map(sessionNow, (row) => row?.state === "idle" ? row : undefined))
      const session = yield* dshBegins
      yield* Queue.offer(hours, { runbook: copies, due_at: hour })
      expect(yield* store.waitFor(store.row("runbook_run", { state: "running" }))).toMatchObject({ runbook: "copies", session })
      expect(set[0]).toHaveLength(1)
    }).pipe(Effect.scoped, Effect.provide(layer))
  })
})

describe("a flag that names a runbook", () => {
  const disk = Slug.make("disk")
  const files = runbookFile("disk", { schedule: null })

  it.effect("makes one run of it, that the loop gives", () => {
    const { asked, layer } = office(files)
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* flagFor(disk, "The disk is full")
      yield* pass(kept)
      const at = (yield* (yield* Store).row("flag", {}))!.at
      expect(yield* runsNow).toEqual([{ runbook: disk, due_at: at, state: "due", session: null }])
      yield* giveAll
      yield* travels
      yield* giveAll
      expect(asked).toEqual(["open", expect.stringContaining("the run of the runbook `disk`")])
      yield* pass(kept)
      const session = (yield* sessionNow)!.id
      expect(yield* runsNow).toMatchObject([{ state: "running", session }])
      yield* reports(session, disk)
      yield* turnEnds(nights, { _tag: "Ended" })
      yield* pass(kept)
      expect(yield* runsNow).toMatchObject([{ state: "done" }])
    }).pipe(Effect.provide(layer))
  })

  it.effect("that was settled, or that came from the board, asks for nothing", () => {
    const { layer } = office(files)
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* flagFor(disk, "Do it", { isOfBoard: true })
      yield* time("1 minute")
      const flag = yield* flagFor(disk, "The disk is full")
      yield* (yield* Store).transaction((tx) => tx.update("flag", { id: flag }, { state: "settled" }))
      yield* pass(kept)
      expect(yield* runsNow).toEqual([])
    }).pipe(Effect.provide(layer))
  })

  it.effect("waits for the run that is at work", () => {
    const { layer } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* pass(kept)
      const session = yield* dshBegins
      yield* began({ runbook: copies, due_at: hour })
      yield* flagFor(copies, "A copy is missing")
      yield* pass(kept)
      expect(yield* runsNow).toHaveLength(1)
      yield* reports(session)
      yield* pass(kept)
      expect(yield* runsNow).toMatchObject([{ state: "done" }, { state: "due" }])
    }).pipe(Effect.provide(layer))
  })
})

describe("the conversation of an area", () => {
  const writes = (header: object) =>
    Effect.flatMap(Records, (records) =>
      Effect.flatMap(records.get("runbook", "copies"), ({ value }) =>
        records.write({ records: [{ kind: "runbook", id: "copies", rev: 1, value: { ...value, header: { ...value.header, ...header } } }], by: "general-cto", message: "Another step" } as never)))

  it.effect("ends when its runbooks say something else, not in the middle of a turn, and its hours go to the next one", () => {
    const { guidance, layer, set } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* pass(kept)
      const session = yield* dshBegins
      yield* writes({ cto: "line-cto/web" })
      guidance.system = "You run `copies` for `line-cto/web`."
      yield* pass(kept)
      expect((yield* sessionNow)!.id).toBe(session)
      yield* turnEnds(nights, { _tag: "Ended" })
      yield* pass(kept)
      const next = (yield* sessionNow)!
      expect(next.id).not.toBe(session)
      expect(set).toHaveLength(2)
      expect((yield* AtWork).goals.size).toBe(0)
      yield* pass(kept)
      expect((yield* sessionNow)!.id).toBe(next.id)
    }).pipe(Effect.provide(layer))
  })

  it.effect("ends when no runbook has its area", () => {
    const { layer, set } = office(runbookFile("copies"))
    return Effect.gen(function*() {
      yield* setClock()
      const kept = nothingKept()
      yield* pass(kept)
      yield* writes({ area: "mornings" })
      yield* pass(kept)
      expect(yield* sessionNow).toBeUndefined()
      expect(set[1]).toMatchObject([{ address: "operator/mornings" }])
      expect(yield* (yield* Store).row("session", { address: nights })).toMatchObject({ state: "ended", end_reason: "no runbook has its area" })
    }).pipe(Effect.provide(layer))
  })
})
