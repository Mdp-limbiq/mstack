import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer } from "effect"
import { pass, setClock, someDay } from "../../../test/support/clock.ts"
import { AccountId, Time } from "../schema/ids.ts"
import { Unavailable } from "../schema/errors.ts"
import { Accounts } from "../services/accounts.ts"
import { MachineStore } from "../services/store.ts"
import { layerTeam, teamFiles, week } from "./fixtures/team.ts"
import { leaveTry, readWhatIsDue, takeTry } from "./keep-read.ts"
import { readOpened } from "../records/machine-files.ts"
import { newState } from "./state.ts"

const plan = AccountId.make("plan-1")

/** A reader that says always the same, and counts. */
const make = (fails = false) => {
  const read: Array<string> = []
  const layer = Layer.effect(Accounts, Effect.gen(function*() {
    const opened = yield* readOpened
    const machine = yield* MachineStore
    return Accounts.of({
      file: Effect.succeed(opened.accounts),
      providers: Effect.succeed(opened.providers),
      readLeft: (id: AccountId) =>
        Effect.gen(function*() {
          read.push(id)
          if (fails) return yield* new Unavailable({ needs: id, says: "it did not answer" })
          yield* week(40, { account: id, read_at: yield* machine.transaction((tx) => Effect.succeed(tx.at)) }).pipe(Effect.provideService(MachineStore, machine))
          return []
        })
    } as never)
  }))
  const tried = new Map<AccountId, number>()
  const look = (...used: ReadonlyArray<string>) => Effect.ignore(readWhatIsDue(tried, Effect.succeed(new Set(used as ReadonlyArray<AccountId>))))
  return { read, look, layer: layer.pipe(Layer.provideMerge(layerTeam(teamFiles(null)))) }
}

const asks = Effect.flatMap(MachineStore, (machine) => machine.transaction((tx) => tx.put("account_state", { ...newState(plan), ask_at: tx.at })))
const askedAt = Effect.flatMap(MachineStore, (machine) => Effect.map(machine.row("account_state", { account: plan }), (row) => row?.ask_at))

describe("when what is left is read", () => {
  it.effect("each ten minutes, only of the accounts that are used and have who reads them", () => {
    const { layer, look, read } = make()
    return Effect.gen(function*() {
      yield* setClock()
      yield* look("key-1")
      assert.deepStrictEqual(read, [])
      yield* look("plan-1", "key-1")
      assert.deepStrictEqual(read, ["plan-1"])
      yield* pass("9 minutes")
      yield* look("plan-1")
      assert.lengthOf(read, 1)
      yield* pass("1 minute")
      yield* look("plan-1")
      assert.deepStrictEqual(read, ["plan-1", "plan-1"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("again as soon as its week begins", () => {
    const { layer, look, read } = make()
    return Effect.gen(function*() {
      yield* setClock()
      yield* week(90, { resets_at: Time.make("2026-12-23T12:03:00.000Z"), read_at: Time.make(someDay) })
      yield* pass("2 minutes")
      yield* look("plan-1")
      assert.deepStrictEqual(read, [])
      yield* pass("1 minute")
      yield* look("plan-1")
      assert.deepStrictEqual(read, ["plan-1"])
    }).pipe(Effect.provide(layer))
  })

  it.effect("when somebody asks, although nobody uses it, at most once a minute, and the one that is new answers", () => {
    const { layer, look, read } = make()
    return Effect.gen(function*() {
      yield* setClock()
      yield* asks
      yield* look()
      assert.deepStrictEqual(read, ["plan-1"])
      yield* pass("30 seconds")
      yield* asks
      yield* look()
      assert.lengthOf(read, 1)
      assert.isNull(yield* askedAt)
      yield* pass("30 seconds")
      yield* asks
      yield* look()
      assert.lengthOf(read, 2)
    }).pipe(Effect.provide(layer))
  })

  it.effect("one that fails is not asked at each look", () => {
    const { layer, look, read } = make(true)
    return Effect.gen(function*() {
      yield* setClock()
      yield* look("plan-1")
      yield* look("plan-1")
      yield* pass("9 minutes")
      yield* look("plan-1")
      assert.lengthOf(read, 1)
      yield* pass("1 minute")
      yield* look("plan-1")
      assert.lengthOf(read, 2)
    }).pipe(Effect.provide(layer))
  })

  it.effect("by one supervisor of the computer at a time", () => {
    const { layer, look, read } = make()
    return Effect.gen(function*() {
      yield* setClock()
      const machine = yield* MachineStore
      yield* Effect.scoped(Effect.andThen(machine.lease("read-left/plan-1", "2 minutes"), look("plan-1")))
      assert.deepStrictEqual(read, [])
      yield* look("plan-1")
      assert.deepStrictEqual(read, ["plan-1"])
    }).pipe(Effect.provide(layer))
  })
})

describe("who asks again a spent account with no hour", () => {
  it.effect("one of them, when it is time, and never for one that has its hour", () =>
    Effect.gen(function*() {
      yield* setClock()
      const machine = yield* MachineStore
      const spent = (next_try_at: string, resets_at: string | null = null) =>
        machine.transaction((tx) => tx.put("account_state", { ...newState(plan), state: "spent", resets_at: resets_at as never, next_try_at: next_try_at as never }))
      yield* spent("2026-12-23T12:01:00.000Z")
      assert.isFalse(yield* takeTry(plan))
      yield* pass("1 minute")
      assert.deepStrictEqual(yield* Effect.all([takeTry(plan), takeTry(plan)]), [true, false])
      yield* leaveTry(plan)
      assert.strictEqual((yield* machine.row("account_state", { account: plan }))?.next_try_at, "2026-12-23T12:01:00.000Z")
      yield* spent(someDay, someDay)
      assert.isFalse(yield* takeTry(plan))
    }).pipe(Effect.provide(layerTeam(teamFiles(null)))))
})
