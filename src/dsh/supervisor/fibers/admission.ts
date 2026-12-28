import { Clock, Effect, Exit, Scope, Stream } from "effect"
import { readComputer } from "../../../core/admission/computer.ts"
import { thisProcess } from "../../../core/admission/here.ts"
import { limits } from "../../../core/admission/rules.ts"
import { countTurn, letRest, turnCanStart } from "../../../core/admission/sessions.ts"
import type { AccountId, Uuid } from "../../../core/schema/ids.ts"
import { Admission } from "../../../core/services/admission.ts"
import { fiber } from "../../../core/services/fiber.ts"
import { Sessions } from "../../../core/services/host.ts"
import { MachineStore, Store } from "../../../core/services/store.ts"
import { layerPlatform } from "../../../platform/layer.ts"
import { AtWork } from "../at-work.ts"
import { orEvery } from "../ticks.ts"

// "Admission" in 05-supervisor.md. Who asks for a place is each turn (`give.ts`) and each run of the checks. Here is what
// nobody asks for: that a place which another project freed wakes this one, that a turn which waits for its checks lends its
// place, and that the computer has its memory back when it is short of it.

/** What the computer has changes with no write, and a process that is killed writes nothing. */
const look = 5000

/** The turns are given when the store of the project changes, and a place of the computer is in the other store. */
const wakeForPlaces = Effect.gen(function*() {
  const store = yield* Store
  const machine = yield* MachineStore
  const computer = yield* readComputer
  let woken = 0
  const wake = Effect.gen(function*() {
    const now = yield* Clock.currentTimeMillis
    // Once for each place: what is given writes too, and it would wake this again
    if (now - woken < look || !(yield* turnCanStart(computer, yield* limits))) return
    woken = now
    yield* store.transaction((tx) => tx.update("service", { name: "dsh" }, { seen_at: tx.at }))
  })
  yield* Stream.runForEach(orEvery(machine.changes, Effect.succeed(look)), () => wake)
})

/** Each turn that calls its model counts in its account, and no other one does. */
const countTurns = Effect.gen(function*() {
  const store = yield* Store
  const { busySince, ends, places } = yield* AtWork
  const all = yield* Effect.scope
  const me = yield* yield* thisProcess
  const counted = new Map<Uuid, Scope.Closeable>()

  const count = Effect.gen(function*() {
    const working = yield* store.rows("session", { state: { in: ["busy", "waiting"] } })
    // The ones that dsh began by itself: a task of an hour, or the next round of a goal
    const alone = new Map(working.filter(({ id, state }) => state === "busy" && busySince.has(id) && !ends.has(id) && !places.has(id)).map(({ account, id }) => [id, account]))
    for (const [id, scope] of counted) {
      if (alone.has(id)) continue
      counted.delete(id)
      yield* Scope.close(scope, Exit.void)
    }
    for (const [id, account] of alone) {
      if (counted.has(id)) continue
      const scope = yield* Scope.fork(all)
      counted.set(id, scope)
      yield* Scope.provide(countTurn(me, account, yield* limits), scope)
    }
    const resting = new Map<AccountId, number>()
    for (const { account, id, state } of working) {
      if (state === "waiting" && places.has(id)) resting.set(account, (resting.get(account) ?? 0) + 1)
    }
    yield* letRest(me, resting)
  })
  yield* Stream.runForEach(orEvery(store.changes, Effect.succeed(look)), () => count)
})

/** The products go first, one at a time (`serve`), and then the sessions at rest: dsh keeps them, and each comes back when it owes something. */
export const makeRoom = Effect.gen(function*() {
  if (!(yield* (yield* Admission).tight)) return
  const store = yield* Store
  if ((yield* store.row("serve", { state: { in: ["starting", "ready", "stopping"] } })) !== undefined) return
  const sessions = yield* Sessions
  const { goals } = yield* AtWork
  for (const { id } of yield* store.rows("session", { state: "idle" })) {
    if (goals.has(id) || (yield* sessions.look(id))?.idle !== true) continue
    yield* sessions.close(id)
  }
})

export const share = Effect.scoped(Effect.all([
  wakeForPlaces,
  countTurns,
  Effect.forever(Effect.andThen(makeRoom, Effect.sleep("10 seconds")))
], { concurrency: "unbounded", discard: true }))

export default fiber({
  name: "admission",
  holds: "sharing the computer and its accounts with the other projects",
  run: Effect.provide(share, layerPlatform)
})
