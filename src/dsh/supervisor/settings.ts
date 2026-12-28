import { Cause, Effect } from "effect"
import { raiseFlag } from "../../core/duties/state/raise-flag.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"
import { defaults } from "../../core/settings.ts"

/** Recovery, dsh and its fibers share one flag. Only settings have a fallback, never the project's checks or permissions. */
export const withDefaults = <A, E, R>(work: Effect.Effect<A, E, R>) => Effect.gen(function*() {
  const records = yield* Records
  const store = yield* Store
  let said = false
  const warn = Effect.fnUntraced(function*(why: string) {
    if (said) return
    yield* raiseFlag(store, {
      facts: ["settings", why],
      subject: "supervisor",
      text: `${why} The supervisor uses the packaged defaults for these settings and tries again.`
    }).pipe(
      Effect.tap(() => Effect.sync(() => { said = true })),
      Effect.catchCause((cause) => Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.logError(`${why} Cannot raise the flag: ${Cause.pretty(cause)}`))
    )
  })
  const settings = records.settings.pipe(
    Effect.tap(({ ignored }) => ignored === undefined ? Effect.void : warn(`These settings in mstack.yaml are outside the allowed ranges: ${ignored.join(", ")}.`)),
    Effect.catchCause((cause) => {
      if (Cause.hasInterruptsOnly(cause)) return Effect.interrupt
      const error = Cause.squash(cause)
      const why = error instanceof Error ? error.message : String(error)
      return Effect.as(warn(`The project settings in mstack.yaml could not be read: ${why}`), defaults)
    })
  )
  return yield* Effect.provideService(work, Records, { ...records, settings })
})
