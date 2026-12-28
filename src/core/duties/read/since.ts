import { Clock, Effect } from "effect"
import { Time } from "../../schema/ids.ts"
import type { MessageKind } from "../../schema/messages.ts"
import { Store } from "../../services/store.ts"

/** The hour of the last message of these kinds, about one thing or about any. Undefined: none was written. */
export const saidAt = Effect.fnUntraced(function*(kinds: ReadonlyArray<MessageKind>, subject?: string) {
  const where = { kind: { in: kinds }, ...(subject === undefined ? {} : { subject }) }
  return (yield* (yield* Store).row("event", where, { order: ["-seq"] }))?.at
})

/**
 * Since when something is owed, when the message that announced it says it. With no message it is since now: there is
 * none that could be taken for its own.
 */
export const sinceSaid = Effect.fnUntraced(function*(kinds: ReadonlyArray<MessageKind>, subject?: string) {
  return (yield* saidAt(kinds, subject)) ?? Time.make(new Date(yield* Clock.currentTimeMillis).toISOString())
})
