import { Effect, Layer } from "effect"
import { finishInfrastructure } from "../../core/infrastructure/finish.ts"
import { finishIntent } from "../../core/owner/index.ts"
import type { IntentRow } from "../../core/schema/tables/index.ts"
import type { ProjectStore } from "../../core/services/store.ts"
import { finishCut } from "../../core/stages/index.ts"
import { recoverPublish } from "../../core/tree/index.ts"
import { layerQueue } from "../../core/tree/layer.ts"
import { layerSandboxOfShell } from "../../dsh/roles/sandbox.ts"

// What a program that was killed left halfway, finished with no supervisor: for `rebuild` and for `retire`.

export interface Line {
  readonly what: string
  readonly count: number
  readonly says: string
}

/** The frame opened the store to keep this call, and a store that was put aside is still the one that it has open. */
export const ownStore = { local: true }

/** What it would have to find out from the outside is in its intent, so each one goes on first. One that cannot stays. */
export const finishIntents = Effect.fnUntraced(function*(store: ProjectStore) {
  const cut = yield* store.rows("intent", { done_at: null }, { order: ["at"] })
  if (cut.length === 0) return []
  const finishOne = (intent: IntentRow) =>
    Effect.gen(function*() {
      if (intent.kind === "publish") yield* recoverPublish(intent)
      if (intent.kind === "request" || intent.kind === "answer" || intent.kind === "product") yield* finishIntent(intent)
      if (intent.kind === "infrastructure") yield* finishInfrastructure(intent)
    }).pipe(Effect.catch((error) => Effect.logWarning(`the ${intent.kind} of ${intent.subject} is not finished: ${error.message}`)))
  yield* Effect.gen(function*() {
    yield* finishCut
    for (const intent of cut) yield* finishOne(intent)
  }).pipe(
    Effect.provide(layerQueue.pipe(Layer.provideMerge(layerSandboxOfShell)), ownStore),
    // With no way to do any of it they all stay
    Effect.catch((error) => Effect.logWarning(`what was cut halfway is not finished: ${error.message}`))
  )
  const left = yield* store.rows("intent", { done_at: null }, { order: ["at"] })
  return [
    { what: "finished", count: cut.length - left.length, says: "were cut halfway, and they are finished" },
    ...left.map((intent) => ({ what: "unfinished", count: 1, says: `the ${intent.kind} of ${intent.subject} was cut halfway and could not be finished. It is tried again when the supervisor starts` }))
  ].filter(({ count }) => count > 0)
})
