import { Effect } from "effect"
import { activeMilestone } from "../../schema/records/milestones.ts"
import { Records } from "../../services/records.ts"
import type { Around } from "./hold-of.ts"

/** What the records say now, for `holdOf`. */
export const aroundNow = Effect.gen(function*() {
  const records = yield* Records
  const milestones = (yield* records.find("milestones"))?.value.header
  const items = (yield* records.list("backlog")).map(({ value: { header } }) => header)
  const active = activeMilestone(milestones, items, (yield* records.list("product-ask")).map(({ value: { header } }) => header))
  const states = new Map(items.map(({ id, state }) => [id as string, state]))
  const requests = new Map((yield* records.list("request")).map(({ id, value: { header } }) => [id as string, header.state]))
  const questions = (yield* records.list("decision")).flatMap(({ id, value: { header: { blocks, state } } }) => state === "asked" ? [{ id, blocks }] : [])
  const around: Around = { active: active?.id, stateOf: (id) => states.get(id), requestState: (id) => requests.get(id), questions }
  return { active, around, items }
})
