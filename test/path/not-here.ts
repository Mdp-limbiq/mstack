import { Effect } from "effect"
import { Unavailable } from "../../src/core/schema/errors.ts"

/** What a piece has and no step of the path asks for. */
export const notHere = (what: string) => Effect.fail(new Unavailable({ needs: what, says: "the path of A0 does not have it" }))
