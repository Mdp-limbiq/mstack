import { Duration, Effect, Option, Schema } from "effect"
import type { Caller } from "../core/program/caller.ts"
import { ProjectName, Time } from "../core/schema/ids.ts"
import type { WakeRow } from "../core/schema/tables/index.ts"
import { MachineStore } from "../core/services/store.ts"
import { printedIn, readingAlone } from "./chat-file.ts"
import type { Printed } from "./chat-file.ts"

// The table `wake` of this computer: what arrived that wakes a chat, and whether the chat took it.

export const timeAfter = (at: Time, lasts: Duration.Input): Time =>
  Time.make(new Date(Date.parse(at) + Duration.toMillis(Duration.fromInputUnsafe(lasts))).toISOString())

/** As the `waitFor` of the store, for what also depends on a file or on the hour: the store says nothing when those change. */
export const waitLooking = Effect.fnUntraced(function*<A, E, R>(look: Effect.Effect<A | undefined, E, R>, every: Duration.Input) {
  const machine = yield* MachineStore
  while (true) {
    const found = yield* Effect.timeoutOption(machine.waitFor(look), every)
    if (Option.isSome(found)) return found.value
  }
})

/** Up to where the inbox of a project was read for this chat. A chat that was registered now starts from 0. */
export const positionOf = Effect.fnUntraced(function*(project: ProjectName, chat: string) {
  const last = yield* (yield* MachineStore).row("wake", { project, chat }, { order: ["-event_seq"] })
  return last?.event_seq ?? 0
})

/** Once for each position, also when the connection broke and it comes again. `isTold`: the chat read it before this. */
export const addWake = Effect.fnUntraced(function*(project: ProjectName, chat: string, event_seq: number, isTold = false) {
  yield* (yield* MachineStore).transaction((tx) =>
    Effect.gen(function*() {
      if ((yield* tx.row("wake", { project, chat, event_seq })) !== undefined) return
      yield* tx.insert("wake", { project, chat, event_seq, at: tx.at, taken_at: isTold ? tx.at : null })
    })
  )
})

/** Wakes it for something that has no position of its own: the last one waits again, if it does not already. */
export const wakeAgain = Effect.fnUntraced(function*(project: ProjectName, chat: string) {
  yield* (yield* MachineStore).transaction((tx) =>
    Effect.gen(function*() {
      const last = yield* tx.row("wake", { project, chat }, { order: ["-event_seq"] })
      if (last?.taken_at === null) return
      yield* tx.put("wake", { project, chat, event_seq: last?.event_seq ?? 1, at: tx.at, taken_at: null })
    })
  )
})

/** What the chat was woken for and did not take yet, the oldest first. */
export const notTaken = Effect.fnUntraced(function*(chat: string, projects: ReadonlyArray<string>) {
  return yield* (yield* MachineStore).rows(
    "wake",
    { chat, project: { in: projects.filter(Schema.is(ProjectName)) }, taken_at: null },
    { order: ["at", "project", "event_seq"] }
  )
})

/** Only these: one that arrived while they were read still has to wake the chat. */
export const take = Effect.fnUntraced(function*(rows: ReadonlyArray<WakeRow>) {
  if (rows.length === 0) return
  yield* (yield* MachineStore).transaction((tx) =>
    Effect.forEach(rows, ({ at, chat, event_seq, project }) =>
      tx.update("wake", { project, chat, event_seq, at, taken_at: null }, { taken_at: tx.at }), { discard: true })
  )
})

/**
 * What `mstack inbox` prints, when it is the registered chat that asks: it took what it was woken for, and its hook does
 * not print any of it again. `projects`: the ones that are read. What could not be read still has to wake the chat.
 */
export const readInbox = <Found extends { readonly items: ReadonlyArray<Printed>; readonly unread: ReadonlyArray<{ readonly project: string }> }, E, R>(
  caller: Caller,
  projects: ReadonlyArray<string>,
  read: Effect.Effect<Found, E, R>
) =>
  Effect.gen(function*() {
    if (caller._tag !== "Controller") return yield* read
    yield* readingAlone(caller.tool, caller.chat, 2)
    // Before it is read: what arrives after that still has to wake the chat
    const woken = yield* notTaken(caller.chat, projects)
    const found = yield* read
    yield* take(woken.filter(({ project }) => !found.unread.some((one) => one.project === project)))
    yield* printedIn(caller, found.items)
    return found
  }).pipe(Effect.scoped)
