import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer, Queue } from "effect"
import { Board, layerBus } from "../../../test/support/bus.ts"
import { pass, setClock } from "../../../test/support/clock.ts"
import { Bus } from "../../core/services/bus.ts"
import type { ChangeTask } from "../../core/services/bus.ts"
import { Stages } from "../../core/services/stages.ts"
import type { ChangeNow } from "../../core/services/stages.ts"
import { Store } from "../../core/services/store.ts"
import { inStage } from "../../programs/board-page/fixtures/office.ts"
import { desk, itemFile } from "../../programs/owner-side/fixtures/desk.ts"
import tasks from "./fibers/tasks.ts"

/** The fiber over a board, with the stages as the test says. */
const trial = Effect.gen(function*() {
  yield* setClock()
  const store = yield* Store
  const bus = yield* Bus
  const asked = yield* Queue.unbounded<ReadonlyArray<ChangeTask>>()
  let open: ReadonlyArray<ChangeNow> = []
  const no = () => Effect.die("nobody asks for it here")
  const something = store.transaction((tx) => tx.event({ actor: "supervise", kind: "service.started", subject: "x", data: { name: "x" } }))
  yield* tasks.run.pipe(
    Effect.provideService(Stages, { open: Effect.sync(() => open), of: no, announce: no, ctoOf: no }),
    Effect.provideService(Bus, {
      ...bus,
      showTasks: (all) => Effect.ensuring(bus.showTasks(all), Queue.offer(asked, all))
    }),
    Effect.forkScoped({ startImmediately: true })
  )
  /** What the board is asked for next. */
  const next = Queue.take(asked)
  expect(yield* next).toEqual([])
  return {
    board: yield* Board,
    next,
    something,
    /** The stage of a change is computed, and what makes it another is always something that was written. */
    now: (all: ReadonlyArray<ChangeNow>) => Effect.andThen(Effect.sync(() => void (open = all)), something)
  }
})
const place = Layer.provideMerge(layerBus, desk({ "backlog/WEB-1.md": itemFile("WEB-1", {}, "La fecha en la lista") }))

const writing = inStage("dates", "writing", "writer/dates", "WEB-1")
const task = { change: "dates", title: "La fecha en la lista", stage: "writing", owes: "writer/dates" }

describe("the tasks of the board", () => {
  it.effect("are one for each open change, and change with it", () =>
    Effect.gen(function*() {
      const { board, next, now } = yield* trial
      yield* now([writing, inStage("words", "checking", null)])
      yield* next
      expect(board.tasks()).toEqual([task, { change: "words", title: "words", stage: "checking", owes: null }])
      yield* now([inStage("dates", "reviewing", "reviewer/dates", "WEB-1")])
      yield* next
      expect(board.tasks()).toEqual([{ ...task, stage: "reviewing", owes: "reviewer/dates" }])
      yield* now([])
      yield* next
      expect(board.tasks()).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(place)))

  it.effect("are not written again when what happened does not change them", () =>
    Effect.gen(function*() {
      const { next, now, something } = yield* trial
      yield* now([writing])
      expect(yield* next).toEqual([task])
      yield* something
      yield* something
      yield* now([])
      expect(yield* next).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(place)))

  it.effect("come back by themselves after the board did not answer", () =>
    Effect.gen(function*() {
      const { board, next, now } = yield* trial
      yield* board.stop
      yield* now([writing])
      yield* next
      expect(board.tasks()).toEqual([])
      yield* board.start
      yield* pass("1 minute")
      yield* next
      expect(board.tasks()).toEqual([task])
    }).pipe(Effect.scoped, Effect.provide(place)))

  it.effect("are asked for once a minute while the board does not answer, whatever happens meanwhile", () =>
    Effect.gen(function*() {
      const { board, next, now, something } = yield* trial
      yield* board.stop
      yield* now([writing])
      yield* next
      yield* something
      yield* something
      yield* board.start
      yield* pass("1 minute")
      yield* next
      // One more that was asked for in between would be here, before this one
      yield* now([])
      expect(yield* next).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(place)))

  it.effect("are looked at again each minute, so what somebody else did to them does not stay", () =>
    Effect.gen(function*() {
      const { board, next, now } = yield* trial
      yield* now([writing])
      yield* next
      yield* (yield* Bus).showTasks([])
      expect(board.tasks()).toEqual([])
      yield* pass("1 minute")
      yield* next
      expect(board.tasks()).toEqual([task])
    }).pipe(Effect.scoped, Effect.provide(place)))

  it.effect("have the name of the change when its item is not there", () =>
    Effect.gen(function*() {
      const { next, now } = yield* trial
      yield* now([inStage("dates", "writing", "writer/dates", "WEB-9")])
      expect(yield* next).toEqual([{ ...task, title: "dates" }])
    }).pipe(Effect.scoped, Effect.provide(place)))
})
