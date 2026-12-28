import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { ScheduleCatalogEntry } from "@deepseek-ai/dsh-schedule"
import { expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Queue, SubscriptionRef } from "effect"
import { pass, setClock } from "../../../test/support/clock.ts"
import { copies, hour, nights, runbookFile, runsNow, session, working } from "../../core/operators/fixtures/nights.ts"
import { beganAtItsHour } from "../../core/operators/runs.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { Store } from "../../core/services/store.ts"
import { Workspaces } from "../../core/services/workspaces.ts"
import { Dsh } from "../roles/dsh.ts"
import { AtWork } from "./at-work.ts"
import { layerUnused, world } from "./fixtures/world.ts"
import { listenToHours, saysItsHour } from "./hour-begins.ts"
import type { Hour } from "./hour-begins.ts"

/** A dsh that wakes the session of the area for `copies`, and has written it or not. */
const office = ({ isWritten = true, folder }: { readonly isWritten?: boolean; readonly folder?: Unavailable } = {}) => {
  const its = world({ opens: true, records: { files: runbookFile("copies") } })
  const warned: Array<string> = []
  const listeners: Array<(payload: object, next: () => Promise<unknown>) => Promise<{ readonly kind: string; readonly messages: ReadonlyArray<{ readonly content: unknown }> }>> = []
  const dsh = {
    logger: { error: (text: string) => warned.push(text), warn: (text: string) => warned.push(text) },
    on: (_name: string, listener: (typeof listeners)[number]) => listeners.push(listener)
  } as unknown as Cordis
  const task = { title: "copies", ...(isWritten && { lastDelivery: { scheduledAt: hour, messageId: "asks" } }) } as unknown as ScheduleCatalogEntry
  const begins = (text = saysItsHour("copies"), kind = "schedule") => {
    const messages = [{ id: "asks", content: [{ type: "text", text }], source: { kind } }]
    return Effect.promise(() => listeners[0]!({ agent: { id: session }, messages, turn: 1 }, async () => ({ kind: "enter", messages })))
  }
  const layer = Layer.mergeAll(
    layerUnused,
    its.layer,
    Layer.succeed(Dsh, dsh),
    folder === undefined ? Layer.empty : Layer.mock(Workspaces)({ folderOf: () => "", bringUpToDate: () => Effect.fail(folder) as never })
  )
  /** Beside the fibers: the one that writes the run of each hour, and the one that knows that the turn began. */
  const listens = Effect.gen(function*() {
    yield* setClock()
    yield* working
    const hours = yield* Queue.unbounded<Hour>()
    const store = yield* Store
    yield* listenToHours(Effect.succeed([task]), hours)
    yield* Effect.forkScoped(Effect.forever(Effect.flatMap(Queue.take(hours), (one) => store.transaction((tx) => beganAtItsHour(tx, nights, one)))))
    yield* (yield* AtWork).started(session, 1)
  })
  return { ...its, warned, begins, listens, layer }
}

it.effect("a turn of an hour begins with its run, its folder as the base is now, and what is now", () => {
  const { begins, folders, guidance, layer, listens } = office()
  guidance.turn = "- Its run of 03:00 gave no report."
  return Effect.gen(function*() {
    yield* listens
    const { kind, messages } = yield* begins()
    expect(kind).toBe("enter")
    expect(messages.map(({ content }) => content)).toEqual([[{ type: "text", text: saysItsHour("copies") }], [{ type: "text", text: guidance.turn }]])
    expect(folders).toEqual([`bring ${nights}`])
    expect(yield* runsNow).toEqual([{ runbook: copies, due_at: hour, state: "running", session }])
  }).pipe(Effect.scoped, Effect.provide(layer))
})

it.effect("it does not begin over a folder that could not be brought up to date, and is no turn", () => {
  const { begins, layer, listens, warned } = office({ folder: new Unavailable({ needs: "the base", says: "git failed" }) })
  return Effect.gen(function*() {
    yield* listens
    expect(yield* begins()).toEqual({ kind: "reject" })
    expect((yield* AtWork).refused.has(session)).toBe(true)
    // Its hour is said again as one with no turn, and the loop gives it
    expect(yield* runsNow).toEqual([])
    expect(warned).toEqual([expect.stringContaining("git failed")])
  }).pipe(Effect.scoped, Effect.provide(layer))
})

it.effect("one that waited behind another turn does not begin in a pause", () => {
  const { begins, folders, layer, listens } = office()
  return Effect.gen(function*() {
    yield* listens
    yield* SubscriptionRef.set((yield* AtWork).mode, "pause")
    expect(yield* begins()).toEqual({ kind: "reject" })
    expect(folders).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(layer))
})

it.effect("one does not begin either when the pause comes while it waits for its run", () => {
  const { begins, layer, listens } = office({ isWritten: false })
  return Effect.gen(function*() {
    yield* listens
    const turn = yield* Effect.forkChild(begins(), { startImmediately: true })
    yield* pass("1 second")
    yield* SubscriptionRef.set((yield* AtWork).mode, "pause")
    yield* pass("30 seconds")
    expect(yield* Fiber.join(turn)).toEqual({ kind: "reject" })
    expect((yield* AtWork).refused.has(session)).toBe(true)
  }).pipe(Effect.scoped, Effect.provide(layer))
})

it.effect("it begins anyway when dsh does not write its hour", () => {
  const { begins, layer, listens, warned } = office({ isWritten: false })
  return Effect.gen(function*() {
    yield* listens
    const turn = yield* Effect.forkChild(begins(), { startImmediately: true })
    yield* pass("30 seconds")
    expect((yield* Fiber.join(turn)).kind).toBe("enter")
    expect(yield* runsNow).toEqual([])
    expect(warned).toEqual([expect.stringContaining("its run is not written")])
  }).pipe(Effect.scoped, Effect.provide(layer))
})

it.effect("what is not of an hour goes on as it is", () => {
  const { begins, folders, layer, listens } = office()
  return Effect.gen(function*() {
    yield* listens
    for (const [text, kind] of [["[SCHEDULE CHANGE] copies", "schedule"], [saysItsHour("copies"), "mstack"]] as const) {
      expect((yield* begins(text, kind)).messages).toHaveLength(1)
    }
    expect(folders).toEqual([])
  }).pipe(Effect.scoped, Effect.provide(layer))
})
