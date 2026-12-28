import { Clock, Effect } from "effect"
import type { Address } from "../../core/schema/address.ts"
import type { Uuid } from "../../core/schema/ids.ts"
import type { SessionRow } from "../../core/schema/tables/index.ts"
import { Duties } from "../../core/services/duties.ts"
import { Goals } from "../../core/services/host.ts"
import type { EndOfTurn } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { settings } from "../../core/settings.ts"
import { accountAfter } from "./account.ts"
import { AtWork, freePlace } from "./at-work.ts"
import type { Known } from "./at-work.ts"
import { countAttempt, giveUp } from "./pass-up.ts"
import { putBack } from "./put-back.ts"
import { restAfter } from "./rest.ts"
import { failedAgain, wentWell } from "./stuck.ts"
import { passedTo } from "./passed-to.ts"
import { passedUp, saidBy, taskOf } from "./task.ts"
import type { Task } from "./task.ts"
import { tellSpent } from "./spent.ts"

// What a turn did, looked at when its session is idle: before that a job of its own may still do what is owed.

export const isOf = (known: ReadonlyArray<Known>, { duty }: Task) => known.some(({ id, revision }) => id === duty.id && revision === duty.revision)

export const tasksNow = Effect.gen(function*() {
  const { attempts } = (yield* settings).duties
  return (yield* (yield* Duties).now).map((duty) => taskOf(duty, attempts))
})

/** No round begins from now on. */
export const dropGoal = Effect.fnUntraced(function*(session: Uuid) {
  const { goals } = yield* AtWork
  if (!goals.delete(session)) return
  yield* (yield* Goals).clear(session).pipe(Effect.catchTag("NotOpen", () => Effect.void))
})

const freeOf = (address: Address) => Effect.map(tasksNow, (tasks) => tasks.filter(({ waits, who }) => who === address && waits === null))

/** The ones that this turn was about, that are still owed and wait for nothing. */
const undone = Effect.fnUntraced(function*({ address, id }: SessionRow, goal: ReadonlyArray<Known>) {
  const store = yield* Store
  const given = new Set((yield* store.rows("inbox", { address, given_to: id, state: "given" })).map(({ message }) => message))
  const mine = yield* freeOf(address)
  const tried = yield* Effect.filter(mine, (task) =>
    isOf(goal, task) ? Effect.succeed(true) : Effect.map(saidBy(store, task), (ids) => ids.some((one) => given.has(one))))
  return yield* Effect.forEach(tried, (task) => Effect.map(passedUp(task, "undone"), (up) => ({ task, up })))
})

const endedWell = Effect.fnUntraced(function*(row: SessionRow) {
  const { id, address } = row
  const store = yield* Store
  const atWork = yield* AtWork
  const { logger } = yield* Dsh
  const goal = atWork.goals.get(id) ?? []
  const tried = yield* undone(row, goal).pipe(
    // What it was told is done all the same. Without this it would be given for ever
    Effect.catch((error) => Effect.as(Effect.sync(() => logger.error(`what ${address} left undone is not known: ${error.message}`)), []))
  )
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.update("inbox", { given_to: id, state: "given" }, { state: "done" })
      yield* Effect.forEach(tried, ({ task, up }) => countAttempt(tx, task, up), { discard: true })
    })
  )
  atWork.well.add(id)
  atWork.rests.delete(address)
  yield* wentWell("turn", address)
  const delay = (yield* settings).duties.reminder_seconds * 1000
  if (delay > 0) {
    const until = (yield* Clock.currentTimeMillis) + delay
    for (const { task: { duty, used, attempts } } of tried) {
      if (used + 1 < attempts) atWork.remindAt.set(taskOf({ ...duty, attempt: duty.attempt + 1 }, attempts).id, until)
    }
  }
  if (goal.length === 0) return
  // The same ones, with attempts left, and nothing else to say. If not, the loop makes another one or none
  const goOn = delay === 0 && tried.filter(({ task }) => isOf(goal, task) && task.used + 1 < task.attempts).length === goal.length
  const waiting = yield* store.row("inbox", { address, state: "waiting", wakes: "yes" })
  if (!goOn || waiting !== undefined) yield* dropGoal(id)
})

const rest = Effect.fnUntraced(function*(address: Address) {
  const { rests } = yield* AtWork
  const times = (rests.get(address)?.times ?? 0) + 1
  rests.set(address, { times, until: (yield* Clock.currentTimeMillis) + restAfter(times, (yield* settings).duties) })
})

/** A turn that did not end well is not an attempt. What it was given waits again, and is said again from the start. */
const endedBadly = Effect.fnUntraced(function*({ account, address, id }: SessionRow, end: EndOfTurn) {
  const atWork = yield* AtWork
  atWork.well.delete(id)
  yield* dropGoal(id)
  yield* (yield* Store).transaction((tx) => putBack(tx, id))
  if (end._tag === "Failed") {
    yield* rest(address)
    yield* failedAgain("turn", address, end.why)
  }
  if (yield* accountAfter(account, end)) yield* tellSpent(account)
})

/** Whoever stopped it says how it goes on. If not, it would begin again with the same, a moment after it was stopped. */
const wasStopped = Effect.fnUntraced(function*({ address, id }: SessionRow, by: Address | undefined) {
  const { well } = yield* AtWork
  well.delete(id)
  yield* dropGoal(id)
  const tasks = by === undefined
    ? []
    : yield* Effect.forEach(yield* freeOf(address), (task) => Effect.map(passedTo(task.duty, task.who, by, "stopped"), (up) => ({ task, up })))
  yield* (yield* Store).transaction((tx) =>
    Effect.gen(function*() {
      yield* tx.update("inbox", { given_to: id, state: "given" }, { state: "done" })
      yield* Effect.forEach(tasks, ({ task, up }) => giveUp(tx, task, up), { discard: true })
    })
  )
})

export const settle = Effect.fnUntraced(function*(session: Uuid, end: EndOfTurn) {
  const atWork = yield* AtWork
  const row = yield* (yield* Store).row("session", { id: session })
  yield* freePlace(session)
  if (row === undefined) return
  const stopped = atWork.stopped.get(session)
  if (stopped !== undefined && end._tag !== "Quota") yield* wasStopped(row, stopped.by)
  else yield* end._tag === "Ended" ? endedWell(row) : endedBadly(row, end)
  if (end._tag === "Ended") yield* accountAfter(row.account, end)
  atWork.stopped.delete(session)
})
