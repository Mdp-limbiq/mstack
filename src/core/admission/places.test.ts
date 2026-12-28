import { describe, expect, it } from "@effect/vitest"
import { Effect } from "effect"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { ChangeName, Commit, Line, Time, Uuid } from "../schema/ids.ts"
import { Address } from "../schema/address.ts"
import { MachineStore } from "../services/store.ts"
import type { ProjectWrites } from "../services/store.ts"
import type { Admission } from "../services/admission.ts"
import { checks, gibibyte, holding, layerOffice, main, Office, product, takes, took, turn } from "./fixtures/office.ts"
import { countTurn, letRest, waitsForPlace } from "./sessions.ts"

const notYet = (work: ReturnType<Admission["Service"]["take"]>) => Effect.flip(Effect.scoped(work))
const slots = Effect.flatMap(MachineStore, (machine) => machine.rows("slot"))
const quick = { ...checks(3), quick: true } as const

describe("an account", () => {
  it.effect("begins with one session at work, and the places are of all the projects of the computer", () =>
    Effect.gen(function*() {
      const { team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      const { back } = yield* holding(one.take(turn()))
      expect(yield* slots).toMatchObject([{ project: "facturas", purpose: "session", port_base: null, weight: 10 }])
      expect(yield* notYet(other.take(turn()))).toMatchObject({ waits_for: "account", says: "main has 1 at work, and it takes 1 at once" })
      // Another account has its own
      yield* other.take(turn(6, "second" as never))
      yield* back
      yield* other.take(turn())
      expect(yield* notYet(one.take(turn()))).toMatchObject({ waits_for: "account" })
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("takes as many as its places say, and fewer when the provider asked to go slower", () =>
    Effect.gen(function*() {
      const { team } = yield* Office
      const one = yield* team("facturas")
      yield* takes(3)
      const { back } = yield* holding(one.take(turn()))
      yield* one.take(turn())
      yield* one.take(turn())
      expect(yield* notYet(one.take(turn()))).toMatchObject({ says: "main has 3 at work, and it takes 3 at once" })
      yield* takes(1)
      yield* back
      expect(yield* notYet(one.take(turn()))).toMatchObject({ says: "main has 2 at work, and it takes 1 at once" })
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("does not count a session that waits for its checks, and counts it again when it goes on", () =>
    Effect.gen(function*() {
      const { team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      yield* one.take(turn())
      expect(yield* notYet(other.take(turn()))).toMatchObject({ waits_for: "account" })
      yield* one.run(letRest(one.me, new Map([[main, 1]])))
      const { back } = yield* holding(other.take(turn()))
      // It is one too many, and nobody else starts until there is room
      yield* one.run(letRest(one.me, new Map()))
      expect(yield* notYet(other.take(turn()))).toMatchObject({ says: "main has 2 at work, and it takes 1 at once" })
      yield* back
      expect(yield* notYet(other.take(turn()))).toMatchObject({ says: "main has 1 at work, and it takes 1 at once" })
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("counts a turn that dsh began by itself", () =>
    Effect.gen(function*() {
      const { team } = yield* Office
      const one = yield* team("facturas")
      const { back } = yield* holding(one.run(countTurn(one.me, main)))
      expect(yield* notYet(one.take(turn()))).toMatchObject({ waits_for: "account" })
      yield* back
      expect(yield* slots).toEqual([])
      yield* one.take(turn())
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("that is spent is tried by one alone after its hour, and nobody stands in its line", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      const machine = yield* MachineStore
      yield* machine.transaction((tx) =>
        tx.put("account_state", { account: main, state: "spent", places: 4, resets_at: null, next_try_at: Time.make("2026-12-23T12:30:00.000Z"), seen_at: null, ask_at: null }))
      expect(yield* notYet(one.take(turn()))).toMatchObject({ waits_for: "account", says: "the account main is spent, and it is tried again at 2026-12-23T12:30:00.000Z" })
      expect(yield* machine.rows("waiting")).toEqual([])
      yield* pass("30 minutes")
      yield* one.take(turn())
      expect(yield* notYet(other.take(turn()))).toMatchObject({ says: "the account main is spent, and it is tried again at 2026-12-23T12:45:00.000Z" })
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("that is spent keeps its hour when what tries it finds no memory", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const one = yield* team("facturas")
      const machine = yield* MachineStore
      yield* machine.transaction((tx) =>
        tx.put("account_state", { account: main, state: "spent", places: 1, resets_at: Time.make(someDay), next_try_at: null, seen_at: null, ask_at: null }))
      yield* set({ memory: { total: 48 * gibibyte, free: 0, pressure: "high" } })
      expect(yield* notYet(one.take(turn()))).toMatchObject({ waits_for: "memory" })
      yield* set({ memory: { total: 48 * gibibyte, free: 0, pressure: "none" } })
      yield* pass("2 seconds")
      yield* one.take(turn())
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))
})

describe("the CPU", () => {
  it.effect("uses only the requesting project's core and spacing limits on the shared machine", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const usual = yield* team("usual")
      const other = yield* team("other", { mstackYaml: { settings: { admission: { cores_per_run: 8, start_seconds: 210 } } } })
      yield* usual.take(checks())
      yield* pass("179 seconds")
      expect(yield* notYet(usual.take(checks()))).toMatchObject({ waits_for: "check slot" })
      yield* pass("1 second")
      expect(yield* notYet(other.take(checks()))).toMatchObject({ waits_for: "check slot" })
      const second = yield* holding(usual.take(checks()))
      yield* second.back
      yield* pass("209 seconds")
      expect(yield* notYet(other.take(checks()))).toMatchObject({ waits_for: "check slot" })
      yield* pass("1 second")
      yield* other.take(checks())
      yield* pass("210 seconds")
      expect(yield* notYet(other.take(checks()))).toMatchObject({ waits_for: "check slot", says: expect.stringContaining("takes 2 at once") })
      yield* usual.take(checks())
      yield* pass("3 minutes")
      expect(yield* notYet(usual.take(checks()))).toMatchObject({ waits_for: "check slot" })
    }).pipe(Effect.scoped, Effect.provide(layerOffice({ load: { cores: 18, lastMinute: 0 } }))))

  it.effect("one run always may start, and another only 3 minutes later, with little load and up to one for each 6 cores", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const one = yield* team("facturas")
      // However loaded it is
      yield* set({ load: { cores: 18, lastMinute: 90 } })
      const first = yield* holding(one.take(checks()))
      expect(first.given.port_base! % 10).toBe(0)
      yield* set({ load: { cores: 18, lastMinute: 11 } })
      expect(yield* notYet(one.take(checks()))).toMatchObject({ waits_for: "check slot", says: "the checks of facturas are running, and another run starts 3 min after the last one" })
      yield* pass("3 minutes")
      yield* set({ load: { cores: 18, lastMinute: 12 } })
      expect(yield* notYet(one.take(checks()))).toMatchObject({ waits_for: "check slot", says: "the checks of facturas are running, and the load of the computer is over 11" })
      yield* set({ load: { cores: 18, lastMinute: 11 } })
      const second = yield* holding(one.take(checks()))
      expect(second.given.port_base).not.toBe(first.given.port_base)
      // One that ended a moment after it began counts too: the load does not say it yet
      yield* second.back
      expect(yield* notYet(one.take(checks()))).toMatchObject({ says: expect.stringContaining("another run starts 3 min") })
      yield* pass("3 minutes")
      yield* one.take(checks())
      yield* pass("3 minutes")
      yield* one.take(checks())
      yield* pass("3 minutes")
      expect(yield* notYet(one.take(checks()))).toMatchObject({ waits_for: "check slot", says: "the checks of facturas are running, and this computer takes 3 at once" })
      yield* first.back
      yield* one.take(checks())
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("a full run takes one place per project", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [one, big] = [yield* team("facturas"), yield* team("catalogo")]
      const first = yield* holding(one.take(checks()))
      yield* pass("3 minutes")
      const second = yield* holding(big.take(checks()))
      expect(second.given.port_base).not.toBe(first.given.port_base)
      expect((yield* slots).filter(({ project }) => project === "catalogo")).toMatchObject([
        { purpose: "check", port_base: second.given.port_base, weight: 1024 }
      ])
      yield* second.back
      expect(yield* slots).toMatchObject([{ project: "facturas", port_base: first.given.port_base, weight: 1024 }])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("actual quick checks skip the load cutoff, not spacing or capacity", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const one = yield* team("facturas")
      const other = yield* team("catalogo")
      yield* one.take(checks())
      yield* set({ load: { cores: 18, lastMinute: 17 } })
      expect(yield* notYet(other.take(quick))).toMatchObject({ says: expect.stringContaining("another run starts 3 min") })
      yield* pass("3 minutes")
      for (const ask of [checks(), checks(3)]) {
        expect(yield* notYet(other.take(ask))).toMatchObject({ waits_for: "check slot", says: expect.stringContaining("load of the computer") })
      }
      yield* other.take(quick)

      yield* set({ load: { cores: 18, lastMinute: 25 } })
      yield* pass("3 minutes")
      for (const ask of [checks(), checks(3)]) {
        expect(yield* notYet(other.take(ask))).toMatchObject({ waits_for: "check slot", says: expect.stringContaining("load of the computer") })
      }
      yield* other.take({ ...quick, class: 2 })
      yield* pass("3 minutes")
      expect(yield* notYet(other.take(quick))).toMatchObject({ waits_for: "check slot", says: expect.stringContaining("takes 3 at once") })
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))
})

describe("the memory", () => {
  const smallMac = { memory: { total: 8 * gibibyte, free: 8 * gibibyte, pressure: "none" }, load: { cores: 24, lastMinute: 1 } } as const

  it.effect("what is reserved stays under the RAM less a quarter, or less 4 GiB", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const one = yield* team("facturas")
      yield* takes(9)
      for (let run = 0; run < 3; run++) {
        yield* one.take(checks())
        yield* pass("3 minutes")
      }
      yield* one.take(turn())
      expect(yield* notYet(one.take(checks()))).toMatchObject({ waits_for: "memory", says: "3082 MiB of 4096 are reserved, and it needs 1024" })
      expect(yield* notYet(one.take(quick))).toMatchObject({ waits_for: "memory" })
      expect(yield* notYet(one.take(product))).toMatchObject({ waits_for: "memory" })
      // A session weighs little
      yield* one.take(turn())
    }).pipe(Effect.scoped, Effect.provide(layerOffice(smallMac))))

  it.effect("a run reserves 1 GiB until 20 were measured, and then the 95th percentile of their peaks", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      const run = (mebibytes: number) =>
        Effect.scoped(Effect.gen(function*() {
          const { used } = yield* one.take(checks())
          // Its `prepare`, and then the checks
          yield* used(1024 ** 2)
          yield* used(mebibytes * 1024 ** 2)
          return (yield* slots)[0]!.weight
        }))
      for (let peak = 101; peak <= 120; peak++) expect(yield* run(peak)).toBe(1024)
      expect(yield* run(3)).toBe(119)
      expect(yield* one.store.rows("event", { kind: "check.measured" }, { order: ["-seq"], limit: 1 })).toMatchObject([{ actor: "check", subject: "facturas", data: { peak_mib: 3 } }])
      // The ones of another project say nothing of these
      yield* other.take(checks())
      expect(yield* slots).toMatchObject([{ weight: 1024 }])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("a run that was cut is not measured", () =>
    Effect.gen(function*() {
      const { team } = yield* Office
      const one = yield* team("facturas")
      const cut = Effect.gen(function*() {
        const { used } = yield* one.take(checks())
        yield* used(5 * 1024 ** 2)
        return yield* Effect.interrupt
      })
      yield* Effect.exit(Effect.scoped(cut))
      expect(yield* one.store.rows("event")).toEqual([])
      expect(yield* slots).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("the checks that alone take more than all of it run when nothing else does, so they are not held for ever", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      yield* takes(2)
      yield* one.store.transaction((tx) =>
        Effect.forEach(Array.from({ length: 20 }), () => tx.event({ actor: "check", kind: "check.measured", subject: "facturas", data: { peak_mib: 9000 } })))
      yield* other.take(turn())
      const { back } = yield* holding(one.take(checks()))
      yield* pass("3 minutes")
      expect(yield* notYet(other.take(checks()))).toMatchObject({ waits_for: "memory" })
      yield* back
      yield* other.take(checks())
      yield* pass("3 minutes")
      expect(yield* notYet(one.take(checks()))).toMatchObject({ waits_for: "memory" })
    }).pipe(Effect.scoped, Effect.provide(layerOffice(smallMac))))

  it.effect("under `high` nothing starts, and under `some` sessions do, and a run of the checks or a product when no other one runs", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const one = yield* team("facturas")
      const now = (pressure: "none" | "some" | "high") => Effect.andThen(set({ memory: { total: 48 * gibibyte, free: 7 * gibibyte, pressure } }), pass("3 minutes"))
      yield* takes(9)
      yield* now("high")
      for (const ask of [turn(1), checks(2), quick, product]) expect(yield* notYet(one.take(ask))).toMatchObject({ waits_for: "memory", says: "the computer is short of memory" })
      yield* now("some")
      const served = yield* holding(one.take(product))
      expect(yield* notYet(one.take(product))).toMatchObject({ waits_for: "memory", says: "the computer has little memory left, and another one is running" })
      yield* one.take(turn())
      // Its change ends with them, and until then the product would not stop
      yield* one.take(checks())
      yield* served.back
      yield* pass("3 minutes")
      for (const ask of [checks(), quick, product]) expect(yield* notYet(one.take(ask))).toMatchObject({ waits_for: "memory" })
      yield* now("none")
      yield* one.take(checks())
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("under `some` a reviewer has its two sides at once, and nobody else has another product", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      yield* set({ memory: { total: 48 * gibibyte, free: 7 * gibibyte, pressure: "some" } })
      const { port_base } = yield* one.take(product)
      const little = { waits_for: "memory", says: "the computer has little memory left, and another one is running" }
      for (const team of [one, other]) expect(yield* notYet(team.take(product))).toMatchObject(little)
      const beside = Effect.succeed(port_base!)
      yield* one.take({ ...product, beside })
      expect(yield* notYet(one.take({ ...product, beside }))).toMatchObject(little)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("is short when the pressure is high for two minutes, and not after a while in which nobody looked", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const { admission: { tight } } = yield* team("facturas")
      const now = (pressure: "some" | "high") => set({ memory: { total: 48 * gibibyte, free: 0, pressure } })
      yield* now("high")
      for (let looks = 0; looks < 4; looks++) {
        expect(yield* tight).toBe(false)
        yield* pass("30 seconds")
      }
      expect(yield* tight).toBe(true)
      yield* now("some")
      yield* pass("5 seconds")
      expect(yield* tight).toBe(false)
      yield* now("high")
      yield* pass("5 seconds")
      expect(yield* tight).toBe(false)
      yield* pass("10 minutes")
      expect(yield* tight).toBe(false)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))
})

describe("a place", () => {
  it.effect("of a process that is no longer there is free, with its turn in the account and its ports", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { dies, team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      yield* one.take(checks())
      yield* one.take(turn())
      expect(yield* notYet(other.take(checks()))).toMatchObject({ waits_for: "check slot" })
      yield* dies(one)
      yield* pass("2 seconds")
      yield* other.take(checks())
      yield* other.take(turn())
      expect((yield* slots).map(({ project }) => project)).toEqual(["catalogo", "catalogo"])
      expect((yield* (yield* MachineStore).rows("lease")).filter(({ name }) => name.startsWith("admission/turn/"))).toHaveLength(1)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("of a product has the ports that it had, or others when somebody listens there, and goes on with its process", () =>
    Effect.gen(function*() {
      const { dies, team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      const asked: Array<number> = []
      const areFree = (base: number) => Effect.sync(() => asked.push(base) > 1)
      const { give, port_base } = yield* one.take({ ...product, before: 23450 as never, areFree })
      expect(asked[0]).toBe(23450)
      expect(port_base).not.toBe(23450)
      expect(asked[1]).toBe(port_base)
      yield* give(other.me)
      yield* dies(one)
      yield* pass("2 seconds")
      // The one that asked is not there, and the product is
      const again = yield* other.take({ ...product, before: port_base })
      expect(again.port_base).not.toBe(port_base)
      expect(yield* slots).toHaveLength(2)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("of a product ends with an error, and holds nothing, when no ports are left", () =>
    Effect.gen(function*() {
      const { team } = yield* Office
      const one = yield* team("facturas")
      const asked = new Set<number>()
      const areFree = (base: number) => Effect.sync(() => !asked.add(base))
      const without = { _tag: "Unavailable", needs: "ten free ports", says: "none of the 1000 groups from 20000 is free" }
      expect(yield* Effect.flip(Effect.scoped(one.take({ ...product, areFree })))).toMatchObject(without)
      expect(asked.size).toBe(1000)
      expect(yield* slots).toEqual([])
      // The places of the computer have them all
      const machine = yield* MachineStore
      yield* machine.transaction((tx) =>
        Effect.forEach([...asked], (base, at) =>
          tx.insert("slot", {
            id: Uuid.make(`11111111-0000-4000-8000-${String(at).padStart(12, "0")}`), project: "otro" as never, purpose: "device", weight: 1 as never,
            port_base: base as never, pid: one.me.pid, pid_started_at: one.me.startedAt, at: tx.at
          }), { discard: true }))
      for (const ask of [checks(), product]) expect(yield* Effect.flip(Effect.scoped(one.take(ask)))).toMatchObject(without)
      yield* one.take(turn())
    }).pipe(Effect.scoped, Effect.provide(layerOffice())), 20_000)
})

describe("one more change", () => {
  const openChange = (name: string) => (tx: ProjectWrites) =>
    tx.insert("change", {
      name: ChangeName.make(name),
      item: null,
      line: Line.make("web"),
      kind: "fix",
      writer: Address.make(`writer/${name}`),
      opened_base: Commit.make("a".repeat(40)),
      into: null,
      swarm: false,
      state: "open",
      touches: "unknown",
      opened_at: tx.at,
      ended_at: null
    })

  it.effect("fits until the limit that the owner set, and `status` can say it", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const { admission: { roomForChange }, run, store } = yield* team("facturas", { openChanges: 1 })
      expect(yield* roomForChange).toBe(true)
      yield* store.transaction(openChange("dates"))
      expect(yield* roomForChange).toBe(false)
      expect(yield* run(waitsForPlace)).toEqual([{ purpose: "change", account: null, who: null, class: 6, since: someDay, waits_for: "limit", says: "the owner wants 1 open changes at most" }])
      yield* store.transaction((tx) => tx.update("change", {}, { state: "merged" }))
      expect(yield* roomForChange).toBe(true)
      expect(yield* run(waitsForPlace)).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))

  it.effect("fits when there is memory for its sessions and its checks, whatever checks run now", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { set, team } = yield* Office
      const one = yield* team("facturas")
      yield* one.store.transaction(openChange("dates"))
      yield* one.take(checks())
      expect(yield* one.admission.roomForChange).toBe(true)
      // A simulator of another project
      const machine = yield* MachineStore
      yield* machine.transaction((tx) =>
        tx.insert("slot", { id: Uuid.make("11111111-0000-4000-8000-000000000000"), project: "otro" as never, purpose: "device", weight: 3500, port_base: null, pid: one.me.pid, pid_started_at: one.me.startedAt, at: tx.at }))
      yield* pass("2 seconds")
      expect(yield* one.admission.roomForChange).toBe(false)
      expect(yield* one.run(waitsForPlace)).toMatchObject([{ purpose: "change", waits_for: "memory", says: "3500 MiB of 4096 are reserved, and with its checks it needs 1044" }])
      yield* set({ memory: { total: 16 * gibibyte, free: 0, pressure: "high" } })
      yield* pass("2 seconds")
      expect(yield* one.admission.roomForChange).toBe(false)
      yield* set({ memory: { total: 16 * gibibyte, free: 0, pressure: "some" } })
      yield* pass("2 seconds")
      expect(yield* one.admission.roomForChange).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(layerOffice({ memory: { total: 8 * gibibyte, free: 0, pressure: "none" } }))))

  it.effect("fits when the product that had the memory is of a process that is no longer there, and nobody asks for a place", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { dies, team } = yield* Office
      const [one, other] = [yield* team("facturas"), yield* team("catalogo")]
      yield* took(one, "serve.ended", 3500)
      yield* one.store.transaction(openChange("dates"))
      yield* other.store.transaction(openChange("prices"))
      yield* one.take(product)
      expect(yield* other.admission.roomForChange).toBe(false)
      yield* dies(one)
      yield* pass("2 seconds")
      expect(yield* other.admission.roomForChange).toBe(true)
      expect(yield* slots).toEqual([])
    }).pipe(Effect.scoped, Effect.provide(layerOffice({ memory: { total: 8 * gibibyte, free: 0, pressure: "none" } }))))

  it.effect("waits while a turn of its project waits for a place", () =>
    Effect.gen(function*() {
      yield* setClock()
      const { team } = yield* Office
      const one = yield* team("facturas")
      const { back } = yield* holding(one.take(turn()))
      expect(yield* one.admission.roomForChange).toBe(true)
      yield* notYet(one.take(turn(3)))
      expect(yield* one.admission.roomForChange).toBe(false)
      expect((yield* one.run(waitsForPlace)).map(({ purpose, waits_for }) => [purpose, waits_for])).toEqual([["change", "account"], ["session", "account"]])
      yield* back
      yield* one.take(turn(3))
      expect(yield* one.admission.roomForChange).toBe(true)
    }).pipe(Effect.scoped, Effect.provide(layerOffice())))
})
