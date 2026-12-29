import { describe, expect, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { now, pass, setClock } from "../../../test/support/clock.ts"
import { layerRecords as memoryRecords } from "../../../test/support/records.ts"
import { layerStore as memoryStore } from "../../../test/support/store.ts"
import { layerMachine } from "../../core/accounts/fixtures/computer.ts"
import { makeProjects } from "../../core/accounts/fixtures/projects.ts"
import { teamFiles, thatIsRead, week } from "../../core/accounts/fixtures/team.ts"
import { keepMonth, keyNamed, layerAccountsWith } from "../../core/accounts/index.ts"
import type { LeftReader } from "../../core/accounts/index.ts"
import { layerRecords } from "../../core/records/index.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { AccountId, Time } from "../../core/schema/ids.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { Duties } from "../../core/services/duties.ts"
import { Records } from "../../core/services/records.ts"
import { MachineStore, Store } from "../../core/services/store.ts"
import { layerStore } from "../../core/state/index.ts"
import { layerSystem } from "../../platform/layer.ts"
import { Dsh } from "../roles/dsh.ts"
import { readEveryTenMinutes } from "./fibers/quota.ts"
import { tellLow } from "./low.ts"
import { hourOfOwner } from "./owner.ts"

const account = AccountId.make("plan-1")
const events = Effect.flatMap(Store, (store) => store.rows("event", { kind: "account.low" }, { order: ["seq"] }))
const notices = Effect.flatMap(Records, (records) => records.list("notice"))
const messages = Effect.flatMap(Store, (store) => store.rows("outbox", { kind: "notice" }))
const fails: LeftReader = () => Effect.fail(new Unavailable({ needs: "the plan", says: "no answer" }))

const team = (low_percent?: number) => Layer.mergeAll(
  memoryRecords({ files: teamFiles(null), mstackYaml: low_percent === undefined ? {} : { settings: { accounts: { low_percent } } } }),
  memoryStore,
  Layer.mock(Duties)({ now: Effect.succeed([]) }),
  Layer.succeed(Dsh, { logger: { error: (message: string) => { throw new Error(message) } } } as never),
  layerAccountsWith(() => Promise.resolve({ default: fails })).pipe(Layer.provide(Layer.mock(Credentials)({})))
).pipe(Layer.provideMerge(layerMachine({
  providers: thatIsRead,
  projects: [
    { name: "facturas", path: "/facturas", host: null, controller: null },
    { name: "otro", path: "/otro", host: "server", controller: null }
  ]
})))

const read = Effect.fnUntraced(function*(left: number, resets_at: Time | null) {
  yield* week(100 - left, { resets_at, read_at: Time.make(yield* now) })
  yield* tellLow
})

describe("account.low", () => {
  it.live("two supervisors each wake their own Controller once with the roles of both projects", () =>
    Effect.gen(function*() {
      const pools = { main: { account, projects: "all" }, spare: { account, projects: "all" } } as const
      const { layer, layerOfOther } = yield* makeProjects({ accounts: { pools, by_pool: { otro: { spare: "plan-2" } } } }, { records: teamFiles(null) })
      const withProject = (one: typeof layer) => Layer.merge(layerStore, layerRecords).pipe(Layer.provideMerge(one))
      const here = yield* Layer.build(withProject(layer))
      const there = yield* Layer.build(withProject(layerOfOther))
      const until = Time.make(new Date(Date.now() + 3_600_000).toISOString())
      const check = Effect.fnUntraced(function*(other: string) {
        yield* tellLow
        expect(yield* events).toMatchObject([{ subject: account, actor: "supervisor", data: { account, window: "week", left_percent: 2, resets_at: until } }])
        expect(yield* messages).toMatchObject([{ address: "controller", wakes: "yes" }])
        const [one, ...more] = yield* notices
        expect(more).toEqual([])
        expect(one!.value.header.kind).toBe("spending")
        const text = one!.value.before
        expect(text).toContain("«plan-1» queda 2 %")
        expect(text).toContain(hourOfOwner(until))
        const [own, away] = text.split(`En «${other}»`)
        expect(own).toContain("escritor")
        expect(away).toContain("escritor")
        expect(own!.includes("revisor")).toBe(other === "otro")
        expect(away!.includes("revisor")).toBe(other === "facturas")
      })
      yield* Effect.provideContext(read(4, until), here)
      yield* Effect.provideContext(tellLow, there)
      for (const project of [here, there]) {
        expect(yield* Effect.provideContext(events, project)).toEqual([])
        expect(yield* Effect.provideContext(notices, project)).toEqual([])
      }
      yield* Effect.provideContext(read(2, until), here)
      expect(yield* Effect.provideContext(notices, there)).toEqual([])
      yield* Effect.provideContext(check("facturas"), there)
      yield* Effect.provideContext(read(1, until), there)
      yield* Effect.provideContext(check("otro"), here)
      yield* Effect.provideContext(check("facturas"), there)
      yield* Effect.provide(check("otro"), withProject(layer), { local: true })
    }).pipe(Effect.scoped, Effect.provide(layerSystem)), 60_000)

  it.effect("waits for a new window even if the percentage goes up and down", () =>
    Effect.gen(function*() {
      yield* setClock()
      const first = Time.make("2026-12-23T13:00:00.000Z")
      const next = Time.make("2026-12-30T13:00:00.000Z")
      yield* read(3, first)
      expect(yield* events).toEqual([])
      for (const left of [2, 1, 4, 2]) {
        yield* pass("10 minutes")
        yield* read(left, first)
      }
      yield* pass("20 minutes")
      yield* tellLow
      expect(yield* events).toHaveLength(1)
      yield* read(90, next)
      yield* pass("10 minutes")
      yield* read(2, next)
      yield* tellLow
      expect(yield* events).toMatchObject([{ data: { resets_at: first } }, { data: { resets_at: next } }])
      expect(yield* messages).toHaveLength(2)
      expect(yield* notices).toHaveLength(2)
    }).pipe(Effect.provide(team())))

  it.effect("zero turns the notice off", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* read(2, null)
      expect(yield* events).toEqual([])
      expect(yield* notices).toEqual([])
    }).pipe(Effect.provide(team(0))))

  it.effect("with nothing left it is spent, and that is said in its own way", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* read(0, null)
      expect(yield* events).toEqual([])
      expect(yield* notices).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("a restart after delivery finishes the mark without repeating the event or notice", () =>
    Effect.gen(function*() {
      yield* setClock()
      const machine = yield* MachineStore
      yield* read(2, null)
      yield* machine.transaction((tx) => tx.update("account_low", { account }, { sent: false }))
      yield* pass("10 minutes")
      yield* read(1, null)
      expect(yield* machine.rows("account_low")).toMatchObject([{ sent: true }])
      expect(yield* events).toHaveLength(1)
      expect(yield* notices).toHaveLength(1)
      expect(yield* messages).toHaveLength(1)
    }).pipe(Effect.provide(team())))

  it.effect("without a reset hour a full refill starts another window", () =>
    Effect.gen(function*() {
      yield* setClock()
      for (const left of [2, 5, 1, 100, 2]) {
        yield* read(left, null)
        yield* pass("10 minutes")
      }
      expect(yield* events).toMatchObject([{ data: { left_percent: 2 } }, { data: { left_percent: 2 } }])
      expect(yield* notices).toHaveLength(2)
    }).pipe(Effect.provide(team())))

  it.effect("at ten percent it speaks at nine, only for the ruling window", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* week(91, { window: "5 h", minutes: 300, resets_at: null })
      yield* read(9, null)
      yield* tellLow
      expect(yield* events).toMatchObject([{ data: { left_percent: 9, window: "5 h", resets_at: null } }])
      yield* read(8, null)
      yield* read(9, null)
      expect(yield* events).toMatchObject([{ data: { window: "5 h" } }, { data: { window: "week" } }])
      expect(yield* notices).toHaveLength(2)
    }).pipe(Effect.provide(team(10))))

  it.effect("a failed reading leaves the old figure in status and tells nobody", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* week(99)
      const [row] = yield* (yield* Accounts).readLeft(account)
      expect(row).toMatchObject({ used_percent: 99, error: "the plan: no answer" })
      yield* tellLow
      expect(yield* events).toEqual([])
      expect(yield* notices).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("a reading of an account no role uses here tells nobody", () =>
    Effect.gen(function*() {
      yield* setClock()
      yield* week(99, { account: AccountId.make("plan-2") })
      yield* tellLow
      expect(yield* events).toEqual([])
      expect(yield* notices).toEqual([])
    }).pipe(Effect.provide(team())))

  it.effect("the supervisor sees a key at 98 percent of its month and gives the first of next month", () =>
    Effect.gen(function*() {
      yield* setClock()
      const key = yield* keyNamed((yield* (yield* Accounts).file).accounts, AccountId.make("key-1"))
      const store = yield* Store
      yield* Effect.forkScoped(readEveryTenMinutes)
      yield* keepMonth(key, { usd: 17 })
      const { until } = yield* keepMonth(key, { usd: 2.6 })
      yield* store.waitFor(store.row("event", { kind: "account.low" }))
      expect(yield* events).toMatchObject([{ data: { account: key.id, window: "month", left_percent: expect.closeTo(2), resets_at: until } }])
      expect(yield* messages).toMatchObject([{ address: "controller", wakes: "yes" }])
      expect((yield* notices)[0]!.value.before).toMatch(/«key-1» queda 2 %.*2027-01-01 00:00.*revisor/s)
    }).pipe(Effect.scoped, Effect.provide(team())))
})
