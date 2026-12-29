import { Clock, Effect, Exit, Scope } from "effect"
import { readHeld } from "../../core/accounts/held.ts"
import { attemptMessages, dutyKinds, priorities } from "../../core/schema/duties.ts"
import type { PriorityClass, WaitsFor } from "../../core/schema/duties.ts"
import type { Address } from "../../core/schema/address.ts"
import type { EventData } from "../../core/schema/events.ts"
import { sha256 } from "../../core/schema/hash.ts"
import type { AccountId, Uuid } from "../../core/schema/ids.ts"
import type { MessageKind } from "../../core/schema/messages.ts"
import type { InboxRow, SessionRow } from "../../core/schema/tables/index.ts"
import { Admission } from "../../core/services/admission.ts"
import type { Rank } from "../../core/services/admission.ts"
import { Guidance } from "../../core/services/guidance.ts"
import { Goals, Sessions } from "../../core/services/host.ts"
import { Store } from "../../core/services/store.ts"
import { Dsh } from "../roles/dsh.ts"
import { settings } from "../../core/settings.ts"
import { AtWork, freePlace } from "./at-work.ts"
import { MissingModelRow } from "./model-of.ts"
import { isDone, isStillFor, isWanted } from "./over.ts"
import { giveUp } from "./pass-up.ts"
import { putBack } from "./put-back.ts"
import { say, saidOf } from "./say.ts"
import { bringFolder, choiceOf, endConversation, sessionOf } from "./session-of.ts"
import type { Choice } from "./session-of.ts"
import { dropGoal, tasksNow } from "./settle.ts"
import { shorten } from "./shorten.ts"
import { failedAgain, wentWell } from "./stuck.ts"
import { leftBehind } from "./task.ts"
import type { Task } from "./task.ts"
import { closeOldWaits, keepWaits } from "./waits.ts"
import { newId, wordsFor } from "./words.ts"

/** A question can be dropped while the turn that asked it is still running. */
const withDroppedQuestions = Effect.fnUntraced(function*(address: Address, text: string) {
  const store = yield* Store
  const last = yield* store.row("event", { kind: "session.turn-started", subject: address }, { order: ["-seq"] })
  const since = last === undefined ? {} : { seq: { after: last.seq } }
  const drops = yield* store.rows("event", { kind: "message.dropped", ...since }, { order: ["seq"] })
  const lines = []
  for (const { data } of drops) {
    const { message, address: to, reason } = data as EventData["message.dropped"]
    const question = yield* store.row("inbox", { message, address: to, kind: "question", from_address: address, state: "dropped" })
    if (question !== undefined) lines.push(`Your question ${message} to ${to} was not delivered because ${reason}.`)
  }
  return [...lines, text].join("\n")
})

/** What changes from one turn to another, and is not in the prompt. Said once while it stays the same and the model has it. */
export const newsFor = Effect.fnUntraced(function*(address: Address, session: Uuid) {
  const { said } = yield* AtWork
  const brief = yield* (yield* Guidance).brief(address, new Set())
  const turn = yield* withDroppedQuestions(address, brief.turn)
  const hash = sha256(turn)
  const last = said.get(session)
  if (turn.trim() === "") return []
  if (last?.hash === hash && (yield* (yield* Sessions).find(session, [last.id])).get(last.id) === "heard") return []
  const id = newId()
  said.set(session, { hash, id })
  return [{ id, text: turn }]
})

/** How soon a turn has to be: as the first of its duties that has the highest class. The time that it waited is of the admission. */
const rankIn = (tasks: ReadonlyArray<Task>): Rank & { readonly class: PriorityClass } => {
  const its = Math.min(...tasks.map(({ duty }) => duty.class), priorities.newWork) as PriorityClass
  const { order, unblocks }: Rank = tasks.find(({ duty }) => duty.class === its)?.duty ?? {}
  return { class: its, ...(unblocks !== undefined && { unblocks }), ...(order !== undefined && { order }) }
}

/** The place of a turn, kept until its session is idle again. False: the duties wait, with the reason. */
const takePlace = Effect.fnUntraced(function*(address: Address, tasks: ReadonlyArray<Task>, account: AccountId) {
  const admission = yield* Admission
  const place = yield* Scope.make()
  const waits_for = yield* Scope.provide(admission.take({ purpose: "session", account, who: address, ...rankIn(tasks) }), place).pipe(
    Effect.as(null),
    Effect.catchTag("NotYet", (error) => Effect.succeed(error.waits_for)),
    Effect.tapError(() => Scope.close(place, Exit.void))
  )
  yield* keepWaits(tasks, () => waits_for)
  if (waits_for === null) return place
  yield* Scope.close(place, Exit.void)
  return undefined
})

/** Starts a turn that has a place: the session is `busy` before dsh knows it, so that a cut in between is found. */
const startTurn = Effect.fnUntraced(function*<E, R>(address: Address, session: Uuid, place: Scope.Closeable, given: ReadonlyArray<InboxRow>, start: Effect.Effect<void, E, R>) {
  const store = yield* Store
  const { busySince, places, waitingForModel } = yield* AtWork
  places.set(session, place)
  busySince.set(session, yield* Clock.currentTimeMillis)
  yield* store.transaction((tx) =>
    Effect.gen(function*() {
      for (const { address, message } of given) {
        yield* tx.update("inbox", { address, message, state: "waiting" }, { state: "given", given_to: session })
      }
      yield* tx.update("session", { id: session }, { state: "busy", end_reason: null })
    })
  )
  yield* start.pipe(
    Effect.tapError(() =>
      Effect.andThen(
        Effect.andThen(freePlace(session), Effect.sync(() => void busySince.delete(session))),
        store.transaction((tx) => Effect.andThen(putBack(tx, session, false), tx.update("session", { id: session }, { state: "idle" })))
      )
    )
  )
  waitingForModel.delete(address)
})

/** A repair starts with a clean conversation when the one of its writer is long, or the table gives it another model. */
const forRepair = Effect.fnUntraced(function*(address: Address, session: Uuid, tasks: ReadonlyArray<Task>, choice: Choice) {
  const store = yield* Store
  const isRepair = tasks.some(({ duty }) => dutyKinds[duty.kind].owed_by === "writer" && duty.class <= priorities.repair && duty.attempt === 0)
  const row = yield* store.row("session", { id: session })
  if (!isRepair || row === undefined || row.turn === 0) return session
  const tokens = (yield* (yield* Sessions).look(session))?.tokens ?? 0
  const isOther = row.model !== choice.model || row.effort !== choice.effort
  if (tokens <= (yield* settings).kept.repair_tokens && !isOther) return session
  yield* endConversation(row, isOther ? "the repair is for another model" : "its conversation was long, and the repair starts a clean one")
  return yield* sessionOf(address, choice)
})

/** A round that was on its way when the goal went away has a turn that asks nothing. What is said now waits for its end. */
const isIdle = (session: Uuid) =>
  Effect.promise(() => new Promise<void>((resolve) => setImmediate(resolve))).pipe(
    Effect.andThen(Effect.flatMap(Sessions, ({ look }) => look(session))),
    Effect.map((now) => now === undefined || now.idle)
  )

const saysADuty: ReadonlyArray<MessageKind> = [...attemptMessages, "duty.escalated"]

/**
 * What says a duty that was done, or changed, while it was on its way: given, it would cost a turn that has nothing to do.
 * One that is owed again waits again, so a pass that knew less than there is now loses nothing.
 */
const keepWhatIsOwed = Effect.fnUntraced(function*(address: Address, tasks: ReadonlyArray<Task>, isOpen: boolean) {
  const store = yield* Store
  // An older supervisor may have sent another reminder after the giver replied.
  const now = new Set(tasks.flatMap(({ duty, id }) => duty.kind === "pending" && duty.given > 0 ? [] : [id]))
  const rows = yield* store.rows("inbox", { address, kind: { in: saysADuty }, state: { in: ["waiting", "dropped"] } })
  const changed = rows.filter(({ message, state }) => (state === "waiting") !== now.has(message))
  // With no session, and nobody wanted for it, what comes back would be dropped again in this pass, and so in every pass
  const comesBack = isOpen || !changed.some(({ state }) => state === "dropped") || (yield* isStillFor(address))
  const others = comesBack ? changed : changed.filter(({ state }) => state === "waiting")
  if (others.length === 0) return
  yield* store.transaction((tx) =>
    Effect.forEach(others, ({ message, state }) =>
      tx.update("inbox", { address, message, state }, { state: state === "waiting" ? "dropped" : "waiting" }), { discard: true }))
})

/** Gives an address, in one turn, all the messages that wait for it. Gives whether there were any. */
const giveWaiting = Effect.fnUntraced(function*(address: Address, open: SessionRow | undefined, tasks: ReadonlyArray<Task>) {
  const store = yield* Store
  const all = yield* store.rows("inbox", { address, state: "waiting" }, { order: ["at"] })
  if (!all.some(({ wakes }) => wakes === "yes")) return false
  // What is about a request that waits for its own limit starts no turn, and is not given with the rest
  const heldBy = yield* readHeld()
  const waiting = all.filter((one) => heldBy(one) === undefined)
  if (!waiting.some(({ wakes }) => wakes === "yes")) return false
  if (open === undefined && !(yield* isWanted(address, waiting))) return true

  const { said } = yield* AtWork
  const choice = yield* choiceOf(address)
  const place = yield* takePlace(address, tasks, choice.account)
  if (place === undefined) return true
  yield* Effect.gen(function*() {
    if (open !== undefined) {
      yield* dropGoal(open.id)
      if (!(yield* isIdle(open.id))) return yield* Scope.close(place, Exit.void)
    }
    const session = yield* Effect.flatMap(sessionOf(address, choice, reviewAttempt(tasks)), (one) => forRepair(address, one, tasks, choice))
    if (open !== undefined) yield* bringFolder(address, open.role)
    const news = yield* newsFor(address, session)
    const words = [...news, ...yield* wordsFor(session, waiting)]
    yield* startTurn(address, session, place, waiting, Effect.flatMap(Sessions, ({ message }) => message(session, words))).pipe(
      // It did not get there, so it is news the next time too
      Effect.onError(() => Effect.sync(() => void said.delete(session)))
    )
  }).pipe(Effect.onError(() => Scope.close(place, Exit.void)))
  return true
})

const goalText = (tasks: ReadonlyArray<Task>) => {
  const lines = tasks.map(({ duty, passed }) =>
    passed ? `- ${duty.address} did not do this, and you have to say how it goes on: ${duty.says}` : `- ${duty.says}`)
  return `Your turn ended and you still owe this:\n\n${lines.join("\n")}\n\n` +
    "Do it now, with the tools that it names: saying that it is done does not do it. If something stops you, ask with `send`. " +
    "mstack closes this goal when it is done; you do not."
}

const reviewAttempt = (tasks: ReadonlyArray<Task>) => tasks.find(({ duty, passed }) => dutyKinds[duty.kind].reading && dutyKinds[duty.kind].direct && !passed)?.id

/** What a turn that ended well left undone is a goal of dsh: 05-supervisor.md. */
const remind = Effect.fnUntraced(function*(address: Address, undone: ReadonlyArray<Task>) {
  const goals = yield* Goals
  const atWork = yield* AtWork
  const choice = yield* choiceOf(address)
  const place = yield* takePlace(address, undone, choice.account)
  if (place === undefined) return
  yield* Effect.gen(function*() {
    const session = yield* sessionOf(address, choice, reviewAttempt(undone))
    // A turn that was cut may have left there what is not owed now, and dsh gives it with the goal
    yield* (yield* Sessions).forget(session)
    const rounds = Math.min(...undone.map(({ used, attempts }) => attempts - used))
    const text = yield* withDroppedQuestions(address, goalText(undone))
    // Before it is there: its first round asks whether it goes on
    atWork.goals.set(session, undone.map(({ duty: { id, revision } }) => ({ id, revision })))
    yield* startTurn(address, session, place, [], goals.create(session, { text, rounds })).pipe(
      Effect.tapError(() => Effect.sync(() => void atWork.goals.delete(session)))
    )
  }).pipe(Effect.onError(() => Scope.close(place, Exit.void)))
})

/** One that dsh lost with no word is as one that was cut. */
const cutIfLost = Effect.fnUntraced(function*({ id, state }: SessionRow) {
  if (state !== "busy" && state !== "waiting") return
  yield* freePlace(id)
  yield* (yield* Store).transaction((tx) => Effect.andThen(putBack(tx, id), tx.update("session", { id }, { state: "idle", end_reason: "cut" })))
})

/** For a place it is asked again each time, and only `Admission` says whether there is one. */
const forPlace: ReadonlySet<WaitsFor> = new Set(["account", "memory", "check slot"])
const isFree = (waits: WaitsFor | null) => waits === null || forPlace.has(waits)

/** `idle`: the sessions that were idle before `tasks` were read. */
const giveTo = Effect.fnUntraced(function*(address: Address, tasks: ReadonlyArray<Task>, idle: ReadonlySet<Uuid>) {
  const store = yield* Store
  const { goals, remindAt, rests, well } = yield* AtWork
  const open = yield* store.row("session", { address, state: { not: "ended" } })
  const now = open === undefined ? undefined : yield* (yield* Sessions).look(open.id)
  yield* keepWaits(tasks.filter(({ waits }) => !isFree(waits)), ({ waits }) => waits)
  if (open !== undefined) {
    if (now === undefined) yield* cutIfLost(open)
    // Its turn ended when dsh and the store both say it: before that nobody looked at what it did
    else if (!now.idle || open.state !== "idle") return
    // Its turn ended since then: what it did, and an attempt that was counted, are in the next pass
    else if (!idle.has(open.id)) return
    // It ends in the next pass, and what waits is for the one after it
    if (yield* isDone(store, open)) return
  }
  if ((rests.get(address)?.until ?? 0) > (yield* Clock.currentTimeMillis)) return
  if (open !== undefined && (yield* shorten(open, now))) return

  // The message of one that waits for the limit of its request comes back when the limit ends
  yield* keepWhatIsOwed(address, tasks.filter(({ waits }) => waits !== "limit"), open !== undefined)
  const at = yield* Clock.currentTimeMillis
  const free = tasks.filter(({ id, waits }) => isFree(waits) && (remindAt.get(id) ?? 0) <= at)
  // One that cannot be written holds neither the others nor what waits, and is said at the end
  const looked = yield* Effect.forEach(free, (task) =>
    Effect.exit(Effect.gen(function*() {
      const said = yield* saidOf(task)
      if (said === "undone") return [task]
      if (said === "on its way") return []
      // The turn before ended well, so it knows what it is
      if (task.used > 0 && open !== undefined && well.has(open.id)) return [task]
      yield* say(task)
      return []
    })))
  if (!(yield* giveWaiting(address, open, free))) {
    const undone = looked.flatMap((one) => Exit.isSuccess(one) ? one.value : [])
    if (undone.length > 0 && (open === undefined || !goals.has(open.id))) yield* remind(address, undone)
  }
  yield* Effect.all(looked, { discard: true })
  yield* wentWell("giving", address)
})

/** The chat of the owner is not a session: what it has to show waits in its inbox. */
const sayToOwner = (tasks: ReadonlyArray<Task>) =>
  Effect.forEach(tasks, (task) => Effect.flatMap(saidOf(task), (said) => said === "no" ? say(task) : Effect.void), { discard: true })

/** What passed up to somebody that left since then goes to the general CTO first: nobody would ever answer it. */
const tasksThatSomebodyHas = Effect.gen(function*() {
  const tasks = yield* tasksNow
  const left = (yield* Effect.forEach(tasks, (task) =>
    leftBehind(task).pipe(
      // One that cannot be known now stays where it is, and does not hold the others
      Effect.catch(() => Effect.undefined),
      Effect.map((up) => up === undefined ? [] : [{ task, up }])
    ))).flat()
  if (left.length === 0) return tasks
  yield* (yield* Store).transaction((tx) => Effect.forEach(left, ({ task, up }) => giveUp(tx, task, up), { discard: true }))
  return yield* tasksNow
})

/** One pass: whoever owes something, in its order, and then whoever has only a message. */
export const giveAll = Effect.gen(function*() {
  const store = yield* Store
  const { logger } = yield* Dsh
  const { failing, remindAt, rests, waitingForModel } = yield* AtWork
  const at = yield* Clock.currentTimeMillis
  for (const [id, until] of remindAt) if (until <= at) remindAt.delete(id)
  const idle = new Set((yield* store.rows("session", { state: "idle" })).map(({ id }) => id))
  const tasks = yield* tasksThatSomebodyHas
  yield* closeOldWaits(tasks)
  const waiting = yield* store.rows("inbox", { state: "waiting", wakes: "yes" }, { order: ["at"] })
  // A CTO that owes nothing is looked at too: its conversation is made shorter while the cache is warm
  const ctos = yield* store.rows("session", { state: "idle", role: { in: ["general-cto", "line-cto"] } })
  const addresses = new Set([...tasks.map(({ who }) => who), ...[...waiting, ...ctos].map(({ address }) => address)])
  // Nothing waits for it now, so what could not be given is no more
  yield* Effect.forEach([...failing.giving.keys()].filter((one) => !addresses.has(one)), (one) => wentWell("giving", one))
  yield* Effect.forEach(addresses, (address) => {
    const its = tasks.filter(({ who }) => who === address)
    return (address === "controller" ? sayToOwner(its) : giveTo(address, its, idle)).pipe(
      // One that cannot be given does not hold the others
      Effect.catch((error) =>
        Effect.gen(function*() {
          if (error instanceof MissingModelRow) {
            if (!waitingForModel.has(address)) {
              waitingForModel.add(address)
              logger.info(`${address} waits: ${error.says}`)
            }
            return
          }
          const until = (yield* Clock.currentTimeMillis) + (yield* settings).duties.retry_seconds * 1000
          rests.set(address, { times: rests.get(address)?.times ?? 0, until })
          logger.error(`something of ${address} was not given: ${error.message}`)
          yield* failedAgain("giving", address, error.message)
        })
      )
    )
  }, { discard: true })
  return tasks
})
