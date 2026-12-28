import { Effect } from "effect"
import type { ProjectName } from "../schema/ids.ts"
import { Store } from "../services/store.ts"
import { defaults } from "../settings.ts"
import { inMebibytes, weightFrom } from "./rules.ts"

// What the next run, or the next product, of this project reserves. Each one that ends leaves what it took as an event.

/** B15 writes the one of a product, that has more to say. The one of the checks is of here. */
const measured = { check: "check.measured", serve: "serve.ended" } as const

export const weightOf = Effect.fnUntraced(function*(purpose: keyof typeof measured, rules = defaults.admission) {
  const events = yield* (yield* Store).rows("event", { kind: measured[purpose] }, { order: ["-seq"], limit: Math.max(rules.history, defaults.admission.history) })
  const estimate = (one: typeof rules) => weightFrom(events.slice(0, one.history).flatMap(({ data }) => {
    const { peak_mib } = data as { readonly peak_mib?: number | null }
    return typeof peak_mib === "number" ? [peak_mib] : []
  }), one)
  // A different sample cannot lower the reservation that other projects count on.
  return Math.max(estimate(defaults.admission), estimate(rules))
})

/** One run has one: the most of its `prepare` and of its tries. */
export const noteCheck = Effect.fnUntraced(function*(project: ProjectName, bytes: number) {
  yield* (yield* Store).transaction((tx) =>
    tx.event({ actor: "check", kind: measured.check, subject: project, data: { peak_mib: inMebibytes(bytes) } }))
})
