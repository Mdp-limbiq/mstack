import { Effect, Layer } from "effect"
import type { Place } from "../core/program/place.ts"
import { Unavailable } from "../core/schema/errors.ts"
import type { Files } from "../core/services/platform.ts"
import type { MachineStore } from "../core/services/store.ts"
import { importModule } from "../modules.ts"

/** `~/.mstack/machine.db`. It is of another piece, `src/core/state`, and what needs it says so when it is not there. */
export const machineStore: Layer.Layer<MachineStore, Unavailable, Place | Files> = Layer.unwrap(Effect.gen(function*() {
  const module = importModule("core/state/index")
  const its = module === undefined ? undefined : yield* Effect.promise(() => module)
  if (its === undefined || !("layerMachineStore" in its)) {
    return yield* new Unavailable({ needs: "the store of this computer", says: "this build of mstack does not have it" })
  }
  return its.layerMachineStore as Layer.Layer<MachineStore, Unavailable, Place | Files>
}))
