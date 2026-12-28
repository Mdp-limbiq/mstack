import { Effect, Layer } from "effect"
import { layerPlatform } from "../../../../test/support/platform.ts"
import { AccountId } from "../../schema/ids.ts"
import { Processes } from "../../services/platform.ts"
import { MachineStore } from "../../services/store.ts"
import { layerAdmissionOver } from "../index.ts"

/** Nine sessions at once with the account `main`, for the tests that are about something else. */
const placesFor = Layer.effectDiscard(Effect.flatMap(MachineStore, (machine) =>
  machine.transaction((tx) =>
    tx.put("account_state", { account: AccountId.make("main"), state: "unknown", places: 9, resets_at: null, next_try_at: null, seen_at: null, ask_at: null }))))

/** The process that runs the tests, as this admission sees it. */
export const layerProcesses = Layer.mock(Processes)({
  identify: (pid) => Effect.succeed({ pid, startedAt: "today", group: pid, command: "dsh" }),
  isAlive: () => Effect.succeed(true)
})

/**
 * The whole admission, in a computer that has room for all and does not look at the one where the tests run. `fresh`: a layer is
 * built once for all who ask for it, and beside `layerAdmission` this one would be the one of the real computer.
 */
export const layerAdmissionAtRest = Layer.merge(Layer.fresh(layerAdmissionOver), placesFor).pipe(
  Layer.provide(layerPlatform({ home: "/home" })),
  Layer.provide(layerProcesses)
)
