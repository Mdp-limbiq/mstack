import { Context, Deferred, Effect, Exit, Layer, Scope, Semaphore, SubscriptionRef } from "effect"
import type { Address } from "../../core/schema/address.ts"
import type { Sha256, Uuid } from "../../core/schema/ids.ts"
import type { EndOfTurn } from "../../core/services/host.ts"
import type { OwedNow } from "../../core/services/duties.ts"

// What the fibers of the supervisor share and nobody has to remember: dsh starts with no session open, so all of it starts
// empty with it. What has to survive is in the store.

/** `stop` is `pause`, and then `supervise` ends dsh. */
export type Mode = "run" | "pause" | "stop"

export type Known = Pick<OwedNow, "id" | "revision">

export interface Rest {
  /** How many turns in a row did not end well. */
  readonly times: number
  readonly until: number
}

export class AtWork extends Context.Service<AtWork, {
  readonly mode: SubscriptionRef.SubscriptionRef<Mode>
  /** What the goal of each session is about. A session that is not here has no goal that goes on. */
  readonly goals: Map<Uuid, ReadonlyArray<Known>>
  /** How the last turn ended, until the session is idle. */
  readonly ends: Map<Uuid, EndOfTurn>
  /** The last turn ended well, so what it left undone is reminded and not said again. */
  readonly well: Set<Uuid>
  /** Since when each one is in a turn, or was given one that dsh has not begun. */
  readonly busySince: Map<Uuid, number>
  /** The turns that mstack stops: since when, and who says how it goes on. Nobody does when there is nothing left to do. */
  readonly stopped: Map<Uuid, { readonly since: number; readonly by: Address | undefined }>
  /** The round of a goal that was refused before it began: its turn is not one. */
  readonly refused: Set<Uuid>
  /** The next reminder of this attempt. A new duty or another message can still start a turn. */
  readonly remindAt: Map<Uuid, number>
  readonly rests: Map<Address, Rest>
  /** Addresses whose wait for a model was logged, until a turn starts. */
  readonly waitingForModel: Set<Address>
  /** What fails each time for an address: since when, and how many times in a row. */
  readonly failing: Readonly<Record<"giving" | "turn", Map<Address, { readonly since: number; readonly times: number }>>>
  /** dsh's schedule and the loop may open the same session at once, and its log has one writer. */
  readonly opening: Semaphore.Semaphore
  /** The ones whose conversation was made shorter, or could not be, since their last turn. `running` while it goes on. */
  readonly shortened: Map<Uuid, "running" | "done">
  /** The hash of what changes and was said the last time to a session, with the id that it has in dsh. */
  readonly said: Map<Uuid, { readonly hash: Sha256; readonly id: Uuid }>
  /** The place of a turn in its account. */
  readonly places: Map<Uuid, Scope.Closeable>
  /** It is past the start of this turn: all that came before it is in the store. */
  readonly reached: (session: Uuid, turn: number) => Effect.Effect<void>
  readonly started: (session: Uuid, turn: number) => Effect.Effect<void>
}>()("mstack/AtWork") {}

export const layerAtWork = Layer.effect(AtWork, Effect.gen(function*() {
  const turns = new Map<Uuid, number>()
  const waiting = new Set<{ readonly session: Uuid; readonly turn: number; readonly done: Deferred.Deferred<void> }>()
  const isPast = (session: Uuid, turn: number) => (turns.get(session) ?? -1) >= turn
  const places = new Map<Uuid, Scope.Closeable>()
  yield* Effect.addFinalizer(() => Effect.forEach([...places.values()], (one) => Scope.close(one, Exit.void), { discard: true }))
  return {
    mode: yield* SubscriptionRef.make<Mode>("run"),
    goals: new Map(),
    ends: new Map(),
    well: new Set(),
    busySince: new Map(),
    stopped: new Map(),
    refused: new Set(),
    remindAt: new Map(),
    rests: new Map(),
    waitingForModel: new Set(),
    failing: { giving: new Map(), turn: new Map() },
    opening: yield* Semaphore.make(1),
    shortened: new Map(),
    said: new Map(),
    places,
    reached: (session, turn) =>
      Effect.gen(function*() {
        if (isPast(session, turn)) return
        const one = { session, turn, done: yield* Deferred.make<void>() }
        waiting.add(one)
        yield* Deferred.await(one.done)
      }),
    started: (session, turn) =>
      Effect.suspend(() => {
        turns.set(session, turn)
        const past = [...waiting].filter((one) => one.session === session && isPast(session, one.turn))
        for (const one of past) waiting.delete(one)
        return Effect.forEach(past, ({ done }) => Deferred.succeed(done, undefined), { discard: true })
      })
  }
}))

export const freePlace = Effect.fnUntraced(function*(session: Uuid) {
  const { places } = yield* AtWork
  const place = places.get(session)
  places.delete(session)
  if (place !== undefined) yield* Scope.close(place, Exit.void)
})
