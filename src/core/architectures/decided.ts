import { Effect } from "effect"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"

// While an architecture works on a point, the record has what its architect writes. What holds is what was decided.

export const decidedIds = (all: ReadonlyArray<KeptRecord<"architecture">>): ReadonlySet<string> =>
  new Set(all.filter(({ value: { header } }) => header.state === "decided" || header.closed !== undefined || header.fresh_read != null).map(({ id }) => id))

/** The text and the marks of a point as its last decision left them, from the history of the branch. Undefined: nobody decided it. */
export const textDecided = Effect.fnUntraced(function*({ id, value }: KeptRecord<"architecture-point">, decided: ReadonlySet<string>) {
  if (value.header.decided === null) return undefined
  if (decided.has(value.header.from)) return value
  return (yield* (yield* Records).history("architecture-point", id)).find((one) => decided.has(one.value.header.from))?.value ?? value
})
