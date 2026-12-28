import { expect } from "@effect/vitest"
import { Context, Effect, Fiber, Layer } from "effect"
import { randomUUID } from "node:crypto"
import { layerPlatform } from "../../../../test/support/platform.ts"
import serve from "../../../programs/serve.ts"
import { layerPorts } from "../../../programs/serve/ports.ts"
import type { Caller } from "../../program/caller.ts"
import { Address } from "../../schema/address.ts"
import { AccountId, ChangeName, Commit, Time, Uuid } from "../../schema/ids.ts"
import type { ServeRow } from "../../schema/tables/index.ts"
import type { ServeSide } from "../../schema/tables/serve.ts"
import { Admission } from "../../services/admission.ts"
import { Jobs } from "../../services/host.ts"
import type { JobNow } from "../../services/host.ts"
import { Processes } from "../../services/platform.ts"
import { MachineStore, Store } from "../../services/store.ts"
import { Workspaces } from "../../services/workspaces.ts"
import { callProgram, refusalOf, role } from "../../tree/fixtures/call.ts"
import { layerSandbox } from "../../tree/fixtures/host.ts"
import { layerShop, recordsOf, Shop, submitted } from "../../tree/fixtures/shop.ts"
import type { Given, ShopOptions } from "../../tree/fixtures/shop.ts"
import { layerAdmissionOver } from "../../admission/index.ts"
import { reviewerOf } from "../sides.ts"
import { serveProducts } from "../watch.ts"
import { endProducts, productsLeft } from "./left.ts"
import { pageFiles, servePage } from "./page.ts"

// A project whose product is a page, with what the supervisor gives to run it: its jobs, a sandbox, and a computer that is
// as the test says. The stores, git, the folders, the processes and the ports are the real ones.

export type Output = {
  readonly change: string
  readonly side: ServeSide
  readonly commit: string
  readonly unsaved: boolean
  readonly url: string | null
  readonly log: string
  readonly warning?: string
}

/** The jobs of dsh, as a map: all of them end with the test. */
const layerJobs = Layer.effect(Jobs, Effect.gen(function*() {
  const scope = yield* Effect.scope
  const all = new Map<string, { readonly now: JobNow; readonly fiber: Fiber.Fiber<void, unknown> }>()
  return Jobs.of({
    start: (name, work) =>
      Effect.gen(function*() {
        const known = all.get(name)
        if (known !== undefined) return known.now
        const now = { id: name, name, started_at: Time.make("2026-12-23T10:00:00.000Z") }
        const ends = Effect.ensuring(Effect.andThen(Effect.yieldNow, work), Effect.sync(() => void all.delete(name)))
        all.set(name, { now, fiber: yield* Effect.forkIn(ends, scope) })
        return now
      }),
    stop: (id) => Effect.suspend(() => all.has(id) ? Effect.asVoid(Fiber.interrupt(all.get(id)!.fiber)) : Effect.void),
    wait: (id) => Effect.suspend(() => all.has(id) ? Effect.asVoid(Fiber.await(all.get(id)!.fiber)) : Effect.void),
    running: Effect.sync(() => [...all.values()].map(({ now }) => now))
  })
}))

/** Whether the computer has been short of memory for two minutes. */
export class Tight extends Context.Service<Tight, { now: boolean }>()("test/Tight") {}
/** The whole admission. Only the two minutes are as the test says. */
const layerTight = Layer.effectContext(Effect.gen(function*() {
  const tight = { now: false }
  return Context.make(Tight, tight).pipe(
    Context.add(Admission, Admission.of({ ...yield* Admission, tight: Effect.sync(() => tight.now) }))
  )
})).pipe(Layer.provide(Layer.fresh(layerAdmissionOver)))

const layerComputer = Layer.unwrap(Effect.map(Shop, ({ home }) => layerPlatform({ home })))

/** A product that its supervisor leaves running ends with the test all the same. */
const layerEnd = Layer.effectDiscard(Effect.flatMap(Shop, ({ project }) => Effect.addFinalizer(() => Effect.ignore(endProducts(project)))))

export const layerOffice = (options: ShopOptions = {}) =>
  Layer.mergeAll(
    layerPorts,
    layerSandbox,
    layerTight,
    layerJobs
  ).pipe(Layer.provideMerge(layerComputer), Layer.provideMerge(layerEnd), Layer.provideMerge(layerShop({
    ...options,
    mstackYaml: { serve: servePage, ...options.mstackYaml },
    files: { ...pageFiles, ...options.files },
    recordFiles: { ...recordsOf("dates"), ...recordsOf("prices", { item: "WEB-002" }), ...options.recordFiles }
  })))

/** The supervisor of the products, while the scope lasts. */
export const supervise = Effect.gen(function*() {
  const me = (yield* (yield* Processes).identify(process.pid))!
  const store = yield* Store
  yield* store.transaction((tx) => tx.put("service", { name: "dsh", port: null, pid: me.pid, pid_started_at: me.startedAt, seen_at: tx.at }))
  yield* Effect.forkScoped(serveProducts, { startImmediately: true })
})

/** An open change with a commit, in the clone of who writes it. `given`: how far it is. */
export const openChange = Effect.fnUntraced(function*(name: string, given: Given = { submit: false }) {
  const { change, commit } = yield* submitted(name, { "page.txt": name }, { item: name === "dates" ? "WEB-001" : "WEB-002", ...given })
  const folder = yield* (yield* Workspaces).make(change, commit)
  return { change, commit, folder }
})

export const writer = (change: string): Caller => role("writer", `writer/${change}`, { change })

/** The two folders of the reviewer of a change, and its session. */
export const openReview = Effect.fnUntraced(function*(change: ChangeName, branch: Commit) {
  const store = yield* Store
  const address = reviewerOf(change)
  const folder = yield* (yield* Workspaces).makeForReview(address, { base: Commit.make((yield* Shop).base), branch })
  const id = Uuid.make(randomUUID())
  yield* store.transaction((tx) =>
    tx.insert("session", {
      id,
      address: Address.make(address),
      role: "reviewer",
      change,
      account: AccountId.make("main"),
      model: "model-b",
      effort: "high",
      workspace: folder,
      wanted: "run",
      state: "busy",
      dsh_session: id,
      brief_path: null,
      brief_sha256: null,
      turn: 1,
      tokens: 0,
      last_seen_at: tx.at,
      end_reason: null
    })
  )
  return { caller: role("reviewer", address, { change, session: id }), folder, session: id }
})

export const serveAs = Effect.fnUntraced(function*(caller: Caller, given: { readonly change: string; readonly side?: "base" | "branch"; readonly stop?: boolean }) {
  const { answers } = yield* callProgram(serve, caller, given)
  return answers[0] as Output
})
export const refusedAs = (caller: Caller, given: Parameters<typeof serveAs>[1]) => refusalOf(serve, caller, given)

/** Waits for what the row of one says. */
export const until = (change: string, side: ServeSide, is: (row: ServeRow) => boolean) =>
  Effect.flatMap(Store, (store) =>
    store.waitFor(Effect.map(store.row("serve", { change: ChangeName.make(change), side }), (row) => row !== undefined && is(row) ? row : undefined)))

export const slots = Effect.flatMap(MachineStore, (machine) => machine.rows("slot", { purpose: "serve" }, { order: ["at"] }))

/** What still runs of the products of this project. */
export const left = Effect.gen(function*() {
  return (yield* productsLeft((yield* Shop).project)).map(({ command }) => command)
})

/** No process and no place, and each row is closed. One that was stopped before it started has no pid; `left` looks for the mark too. */
export const nothingIsLeft = Effect.gen(function*() {
  expect(yield* left).toEqual([])
  expect(yield* slots).toEqual([])
  const rows = yield* (yield* Store).rows("process", { purpose: "serve" })
  expect(rows.filter(({ state }) => state !== "ended")).toEqual([])
})
