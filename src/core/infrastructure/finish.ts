import { Effect } from "effect"
import { finishMove } from "../architectures/move.ts"
import type { IntentRow } from "../schema/tables/index.ts"
import { Store } from "../services/store.ts"
import { reading } from "./read.ts"

/** For the recovery of the supervisor. A reading that was cut is done again at its hour, so it leaves no trace of its own. */
export const finishInfrastructure = (intent: IntentRow) =>
  intent.subject === reading
    ? Effect.flatMap(Store, (store) => store.transaction((tx) => tx.remove("intent", { id: intent.id })))
    : finishMove(intent)
