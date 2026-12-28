import { Effect } from "effect"
import type { IntentRow } from "../../schema/tables/index.ts"
import { Store } from "../../services/store.ts"
import { finishGivingUp } from "./abandon.ts"
import { GivenUp } from "./giving-up.ts"
import { dataOf } from "./intent.ts"
import { finishOpening, Opening } from "./opening.ts"

const finishOne = Effect.fnUntraced(function*(intent: IntentRow) {
  if (intent.kind === "open") yield* finishOpening(intent.id, yield* dataOf(Opening, intent))
  if (intent.kind === "abandon") yield* finishGivingUp(intent.id, yield* dataOf(GivenUp, intent))
})

/**
 * During recovery, each `open` and `abandon` that was cut goes on from where it was.
 * One that cannot does not hold the others: it is given back, and stays for the next start.
 */
export const finishCut = Effect.gen(function*() {
  const cut = yield* (yield* Store).rows("intent", { kind: { in: ["open", "abandon"] }, done_at: null }, { order: ["at"] })
  const tried = yield* Effect.forEach(cut, (intent) =>
    finishOne(intent).pipe(Effect.as([]), Effect.catch((error) => Effect.succeed([{ intent, error }]))))
  return tried.flat()
})
