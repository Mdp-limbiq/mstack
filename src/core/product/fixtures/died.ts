import { Effect } from "effect"
import type { RecordKindName } from "../../schema/records/index.ts"
import { Records } from "../../services/records.ts"
import { Store } from "../../services/store.ts"

// A program that died in the middle, and what it left. And two at once, with what one of them does put in a place of the other.

type Any = Effect.Effect<unknown, unknown, any>
const once = (what: Any) => {
  let isDone = false
  return Effect.suspend(() => {
    if (isDone) return Effect.void
    isDone = true
    return Effect.orDie(what)
  })
}

/** `other` is done whole after `run` read the records of this kind, and before its intent is there. */
export const enterAfterLook = Effect.fnUntraced(function*<A, E, R>(kind: RecordKindName, other: Any, run: Effect.Effect<A, E, R>) {
  const real = yield* Records
  const enters = once(Effect.provideService(other, Records, real))
  const list: typeof real.list = (which) => which === kind ? Effect.tap(real.list(which), () => enters) as never : real.list(which)
  return yield* run.pipe(Effect.provideService(Records, Records.of({ ...real, list })))
})

/** `other` is done whole when the intent of `run` is there, and before its records are. */
export const enterBeforeWrite = Effect.fnUntraced(function*<A, E, R>(other: Any, run: Effect.Effect<A, E, R>) {
  const real = yield* Records
  const enters = once(Effect.provideService(other, Records, real))
  return yield* run.pipe(Effect.provideService(Records, Records.of({ ...real, write: (what) => Effect.andThen(enters, real.write(what)) as never })))
})

export const openIntents = Effect.flatMap(Store, (store) => store.rows("intent", { done_at: null }))

/** Dies after the intent (`false`), or after the records are written. */
export const dieIn = Effect.fnUntraced(function*(records: boolean, run: Effect.Effect<unknown, unknown, any>, kind: "product" | "request" = "product") {
  const real = yield* Records
  const dies = Records.of({ ...real, write: (what) => Effect.andThen(records ? real.write(what) : Effect.void, Effect.die("the power went out")) })
  yield* Effect.exit(run.pipe(Effect.provideService(Records, dies)))
  const [left, ...others] = yield* openIntents
  if (left?.kind !== kind || others.length > 0) throw new Error(`it left ${others.length + (left === undefined ? 0 : 1)} intents, and one of the kind ${kind} was expected`)
  return left
})
