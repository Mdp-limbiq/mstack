import { Effect } from "effect"
import type { ChangeName } from "../../schema/ids.ts"
import type { Touches } from "../../schema/records/backlog.ts"
import { Store } from "../../services/store.ts"
import { thatMeet } from "../facts/paths.ts"

export interface Shares {
  readonly change: ChangeName
  readonly files: ReadonlyArray<string>
  readonly after_helps: boolean
}

/**
 * The open changes that touch a same path. Waiting for one helps when it was handed over: it enters soon, and most pairs
 * that share a file meet in no line.
 */
export const overlapsOf = Effect.fnUntraced(function*(
  { after, name, touches }: { readonly name: ChangeName; readonly touches: Touches; readonly after: ReadonlyArray<ChangeName> }
) {
  if (touches === "unknown") return []
  const store = yield* Store
  const others = yield* store.rows("change", { state: { in: ["opening", "open"] }, name: { not: name } }, { order: ["opened_at", "name"] })
  const shared = others.flatMap((other) => {
    const files = other.touches === "unknown" ? [] : thatMeet(touches, other.touches)
    return files.length === 0 ? [] : [{ change: other.name, files }]
  })
  return yield* Effect.forEach(shared, (one) =>
    Effect.map(store.row("submission", { change: one.change }), (handed): Shares => ({
      ...one,
      after_helps: handed !== undefined && !after.includes(one.change)
    })))
})
