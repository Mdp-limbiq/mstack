import { Context } from "effect"
import type { Effect } from "effect"
import type { AnyProgram } from "../../core/program/contract.ts"
import type { Misused, Unavailable } from "../../core/schema/errors.ts"

/** The programs of mstack, by their name. `loadProgram` of src/programs is one. */
export class Programs extends Context.Service<Programs, {
  readonly load: (name: string) => Effect.Effect<AnyProgram, Misused | Unavailable>
}>()("mstack/Programs") {}
