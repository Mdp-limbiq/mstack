import { Effect } from "effect"
import type { Unavailable } from "../schema/errors.ts"
import type { ChangeName } from "../schema/ids.ts"
import type { Stages } from "../services/stages.ts"
import type { ProjectStore, ProjectWrites } from "../services/store.ts"
import type { TreeError } from "../services/tree.ts"

/** One transaction that tells the stage of each of those changes. */
export const announceAll = <E, R>(
  { stages, store }: { readonly stages: Stages["Service"]; readonly store: ProjectStore },
  changes: ReadonlyArray<ChangeName>,
  body: (tx: ProjectWrites) => Effect.Effect<unknown, E, R>
): Effect.Effect<unknown, E | TreeError | Unavailable, R> =>
  store.transaction((tx) =>
    [...new Set(changes)].reduce<Effect.Effect<unknown, E | TreeError | Unavailable, R>>(
      (inner, change) => stages.announce(tx, change, inner),
      body(tx)
    )
  )
