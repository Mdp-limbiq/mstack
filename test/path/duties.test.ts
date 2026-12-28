import { expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { join } from "node:path"
import { AccountId, ChangeName } from "../../src/core/schema/ids.ts"
import { Processes } from "../../src/core/services/platform.ts"
import { MachineStore, Store } from "../../src/core/services/store.ts"
import { layerSystem } from "../../src/platform/layer.ts"
import { makeModelServer, quotaEnded, say } from "../support/model-server/index.ts"
import type { ScriptedSession, Turn } from "../support/model-server/index.ts"
import { makeWorld, outsideTemporary } from "../support/world.ts"
import { confirm, ctosOf, first, prepared, recordsOf, resultsOf, waitUntilClosed, waitUntilMerged, workersOf } from "./case.ts"
import type { Case } from "./case.ts"
import { askForCut } from "./cut-here.ts"
import { startDsh } from "./dsh.ts"
import { layerStoresOf } from "./layer.ts"

// What the supervisor does when a model does not do what it owes, and when something is cut: "Done when" of A8.

const turnsOf = (session: ScriptedSession) => session.turns as ReadonlyArray<Turn>
const change = ChangeName.make(first.change)

/** A world with one request, a CTO that reads, and what each worker does before what it should. */
const begin = Effect.fnUntraced(function*(before: { readonly writer?: ReadonlyArray<Turn>; readonly reviewer?: ReadonlyArray<Turn> } = {}, one: Case = first) {
  const world = yield* makeWorld({ inside: outsideTemporary, records: recordsOf(one) })
  const [writer, reviewer] = workersOf(one, join(world.project, "outside.txt"))
  const model = yield* makeModelServer({
    sessions: [
      ...ctosOf([one]),
      { ...writer!, turns: [...before.writer ?? [], ...turnsOf(writer!)] },
      { ...reviewer!, turns: [...before.reviewer ?? [], ...turnsOf(reviewer!)] }
    ]
  })
  return { world, model }
})

const didIt = [say("I did all of it.")]

it.live("a writer and a reviewer that only say that they did it get two more rounds, and then the CTO gives it again", () =>
  Effect.gen(function*() {
    const { model, world } = yield* begin({ writer: [didIt, didIt, didIt], reviewer: [didIt, didIt, didIt] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const dsh = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* dsh.unlessItEnds(waitUntilClosed(world, first, true))

      const passed = yield* store.rows("outbox", { kind: "duty.escalated", subject: first.change })
      expect(passed.map(({ address, subject }) => [address, subject])).toEqual([["line-cto/web", first.change], ["line-cto/web", first.change]])
      expect((yield* store.rows("direction", { change }, { order: ["at"] })).map(({ to }) => to)).toEqual(["writer", "reviewer"])
      // The two rounds are goals of dsh in the same conversation, and the third thing that it was asked is not another one
      const [one] = model.requestsOf(`writer/${first.change}`)
      const third = model.requestsOf(`writer/${first.change}`)[2]
      expect(third?.conversation.filter(({ kind }) => kind === "user").length).toBeGreaterThan(one!.conversation.filter(({ kind }) => kind === "user").length)
      expect(third?.conversation.some(({ text }) => text.includes("Your turn ended and you still owe this"))).toBe(true)
      // The writer goes on in its conversation. A review is read again by another one, that did not see it
      expect(yield* store.rows("session", { role: "writer" })).toHaveLength(1)
      const readers = yield* store.rows("session", { role: "reviewer" })
      expect(readers).toHaveLength(2)
      const last = model.requestsOf(`reviewer/${first.change}`).at(-1)
      expect(last?.conversation.some(({ text }) => text.includes("I did all of it."))).toBe(false)
      expect(last?.conversation.some(({ text }) => text.includes("Do it with the tool, and do not only say it"))).toBe(true)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("a turn that is cut by quota goes on when the account opens, with no round lost and none added", () =>
  Effect.gen(function*() {
    // One that was not done, then the cut, and then the two that were left
    const { model, world } = yield* begin({ writer: [didIt, [quotaEnded()], didIt, didIt] })
    yield* Effect.gen(function*() {
      const store = yield* Store
      const machine = yield* MachineStore
      const dsh = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      const account = AccountId.make("main")
      yield* dsh.unlessItEnds(machine.waitFor(machine.row("account_state", { account, state: "spent" })))
      const waits = store.row("duty_state", { waits_for: "account" })
      expect((yield* dsh.unlessItEnds(store.waitFor(waits))).attempt).toBe(1)
      const askedThen = model.requestsOf(`writer/${first.change}`).length
      expect(askedThen).toBe(2)
      // Its hour comes
      yield* machine.transaction((tx) => tx.update("account_state", { account }, { resets_at: tx.at, next_try_at: tx.at }))

      yield* dsh.unlessItEnds(waitUntilMerged(first))
      const passed = yield* store.rows("outbox", { kind: "duty.escalated", subject: first.change })
      expect(passed.map(({ address }) => address)).toEqual(["line-cto/web"])
      // The first, the one that was cut, and the other two: three attempts
      const asked = model.requestsOf(`writer/${first.change}`)
      expect(asked.findIndex(({ conversation }) => conversation.some(({ text }) => text.includes("do not only say it")))).toBe(4)
      expect((yield* store.rows("event", { kind: { in: ["account.spent", "account.open"] } }, { order: ["seq"] })).map(({ kind }) => kind)).toEqual(["account.spent", "account.open"])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("an item that is prepared opens by itself, once, although dsh is killed in the middle of it", () =>
  Effect.gen(function*() {
    const { model, world } = yield* begin({}, prepared)
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes
      const cut = yield* askForCut(world.project, "before the message")
      const one = yield* startDsh(world, model.url)
      yield* confirm(world, prepared)
      yield* one.unlessItEnds(cut.arrived)
      yield* processes.endGroup(one, 0)
      yield* one.exitCode

      const two = yield* startDsh(world, model.url)
      yield* two.unlessItEnds(waitUntilClosed(world, prepared, true))
      expect(yield* store.rows("change")).toMatchObject([{ name: prepared.change, state: "merged" }])
      // Its CTO has a copy, that woke nobody
      const told = yield* store.rows("outbox", { kind: "change.assigned" })
      expect(told).toMatchObject([{ address: `writer/${prepared.change}`, copy_to: "line-cto/web" }])
      expect(yield* world.git("show", `mstack/records:changes/${prepared.change}.md`)).toContain("by: supervisor")
      expect(resultsOf(model, "general-cto").some((text) => text.includes("is open"))).toBe(false)
      expect(resultsOf(model, "line-cto/web").some((text) => text.includes("is open"))).toBe(false)
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("dsh is killed when a tool of the CTO did nothing yet, and the CTO is told and calls it again", () =>
  Effect.gen(function*() {
    const { model, world } = yield* begin({}, prepared)
    yield* Effect.gen(function*() {
      const processes = yield* Processes
      const cut = yield* askForCut(world.project, "before the request is taken")
      const one = yield* startDsh(world, model.url)
      yield* confirm(world, prepared)
      yield* one.unlessItEnds(cut.arrived)
      yield* processes.endGroup(one, 0)
      yield* one.exitCode

      const two = yield* startDsh(world, model.url)
      yield* two.unlessItEnds(waitUntilClosed(world, prepared, true))
      // What it called has no result, so it calls it again
      const conversation = model.requestsOf("general-cto").at(-1)?.conversation ?? []
      expect(conversation.filter(({ kind, tool }) => kind === "call" && tool === "request_take")).toHaveLength(2)
      expect(yield* world.git("show", `mstack/records:requests/${prepared.request}.md`)).toContain(`items:\n  - ${prepared.item}`)
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)

it.live("dsh is killed when the base already has the change and nothing says so, and it is merged once", () =>
  Effect.gen(function*() {
    const { model, world } = yield* begin()
    yield* Effect.gen(function*() {
      const store = yield* Store
      const processes = yield* Processes
      const cut = yield* askForCut(world.project, "before the end")
      const one = yield* startDsh(world, model.url)
      yield* confirm(world, first)
      yield* one.unlessItEnds(cut.arrived)
      yield* processes.endGroup(one, 0)
      yield* one.exitCode
      const published = yield* world.git("rev-parse", "main")
      expect(yield* store.row("change", { name: change })).toMatchObject({ state: "open" })

      const two = yield* startDsh(world, model.url)
      yield* two.unlessItEnds(waitUntilClosed(world, first, true))
      expect(yield* world.git("rev-parse", "main")).toBe(published)
      expect((yield* world.git("rev-list", "--merges", "main")).split("\n")).toHaveLength(1)
      expect(yield* store.rows("event", { kind: "batch.published" })).toHaveLength(1)
      expect(yield* two.log).toContain("was cut halfway, and it is finished")
      expect(yield* store.rows("intent", { done_at: null })).toEqual([])
      expect(model.unexpected).toEqual([])
    }).pipe(Effect.provide(layerStoresOf(world)))
  }).pipe(Effect.provide(layerSystem)), 360_000)
