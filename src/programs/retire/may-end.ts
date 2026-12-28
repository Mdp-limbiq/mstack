import { Effect } from "effect"
import { Refused } from "../../core/schema/errors.ts"
import { endsProject } from "../../core/schema/records/decision.ts"
import { Records } from "../../core/services/records.ts"
import { Store } from "../../core/services/store.ts"

// Whether a project may end: the three things that `retire` refuses for.

/** By the store and by the records: with a store that was lost, only the second ones say it. */
export const refuseOpenChange = Effect.gen(function*() {
  const rows = yield* (yield* Store).rows("change", { state: { in: ["opening", "open"] } })
  const records = (yield* (yield* Records).list("change")).filter(({ value }) => value.header.outcome === "open")
  const open = [...new Set([...rows.map(({ name }) => name), ...records.map(({ value }) => value.header.name)])].sort()
  if (open.length === 0) return
  return yield* new Refused({
    rule: "open-change",
    says: `There is work that did not end: ${open.join(", ")}`,
    satisfy: "Each one is merged, or its CTO ends it with `mstack abandon`. Then call this again"
  })
})

const refuseServices = Effect.gen(function*() {
  const costs = yield* (yield* Records).find("costs")
  const left = (costs?.value.header.services ?? []).filter((one) => one.paid_by_month > 0 && one.how_to_close === null)
  if (left.length === 0) return
  return yield* new Refused({
    rule: "service-without-close",
    says: `\`costs.md\` does not say how it is closed: ${left.map(({ name }) => name).join(", ")}. It would be paid for ever`,
    satisfy: "The general CTO writes `how_to_close` of each one, with `mstack record put costs`"
  })
})

const refuseUndecided = Effect.gen(function*() {
  const all = (yield* (yield* Records).list("decision")).filter(({ value }) => value.header.state === "answered")
  const replaced = new Set<string | undefined>(all.map(({ value }) => value.header.replaces))
  const isDecided = all.some(({ id, value: { header: { answer, options } } }) =>
    !replaced.has(id) && options !== "not recorded" && options.some((option) => option.key === answer?.key && endsProject(option)))
  if (isDecided) return
  return yield* new Refused({
    rule: "no-decision",
    says: "The owner has not decided that this project ends",
    satisfy: "The general CTO asks it with `ask-owner`. The option that ends it has `sets: { retire: true }`. Call this again when the owner chose it"
  })
})

export const refuseUnlessItMayEnd = Effect.andThen(Effect.andThen(refuseOpenChange, refuseServices), refuseUndecided)
