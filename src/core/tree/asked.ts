import { Effect, Option, Schema } from "effect"
import { BatchId, ChangeName, Commit, Text, Uuid } from "../schema/ids.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { Store } from "../services/store.ts"
import { Tree } from "../services/tree.ts"
import { putBack } from "./batch.ts"
import type { Where } from "./folder.ts"
import { halfway, orTold } from "./move.ts"
import type { Settled } from "./move.ts"
import { clear } from "./own-run.ts"

// Unfinished publish intents from projects that used their own merge program.

/** The program is asked to merge one change, with the base at `base`. If this is still open, it was cut, and nobody knows whether it merged. */
const Asked = Schema.Struct({ asked: Schema.Struct({ batch: BatchId, change: ChangeName, base: Commit, run: Uuid, log: Text }) })
/** The base of the project's folder goes to where the program left it. */
const Followed = Schema.Struct({ follows: Schema.Struct({ from: Commit, to: Commit, changes: Schema.Array(ChangeName) }) })

const Own = Schema.Union([Asked, Followed])
type Own = typeof Own.Type

/** Undefined for the intent of a batch of the queue. */
export const readOwn = ({ data }: Pick<IntentRow, "data">): Own | undefined => Option.getOrUndefined(Schema.decodeUnknownOption(Own)(data))

export const recoverOwn = Effect.fnUntraced(function*(where: Where, intent: IntentRow, own: Own) {
  const store = yield* Store
  if ("asked" in own) {
    yield* clear(where, own.asked.run)
    yield* putBack(own.asked.batch, intent.id)
    return { _tag: "Again", results: [] } satisfies Settled
  }
  const move = { ...own.follows, subject: "outside-the-queue" }
  const moved = yield* orTold(where, move, (yield* Tree).finishPublish(move.from, move.to))
  if (moved._tag === "Waits") return moved
  if (moved._tag === "Halfway") return yield* halfway(where, move, moved.files)
  yield* store.transaction((tx) => tx.settle(intent.id))
  return { _tag: "Again", results: [] } satisfies Settled
})
