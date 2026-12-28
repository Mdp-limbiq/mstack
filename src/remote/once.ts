import { Effect, Semaphore } from "effect"

/** Done once, and again only while it fails: the notifier lives for weeks, and what failed on one day may work on the next. */
export const untilDone = <A, E, R>(work: Effect.Effect<A, E, R>): Effect.Effect<Effect.Effect<A, E, R>> =>
  Effect.map(Semaphore.make(1), (one) => {
    let done: { readonly value: A } | undefined
    return one.withPermit(Effect.suspend(() =>
      done === undefined ? Effect.tap(work, (value) => Effect.sync(() => void (done = { value }))) : Effect.succeed(done.value)
    ))
  })
