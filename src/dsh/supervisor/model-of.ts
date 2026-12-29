import { Effect } from "effect"
import { pathsThatMeet } from "../../core/duties/items/paths.ts"
import { secondOpinion } from "../../core/questions/second-opinion.ts"
import { parseAddress } from "../../core/schema/address.ts"
import type { Address } from "../../core/schema/address.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import type { ChangeName, TeamRole } from "../../core/schema/ids.ts"
import { dangerOf, roleRow } from "../../core/schema/records/index.ts"
import type { RoleChoice } from "../../core/schema/records/project.ts"
import { Records } from "../../core/services/records.ts"
import { Stages } from "../../core/services/stages.ts"

/** The owner has yet to choose a model for this role. */
export class MissingModelRow extends Unavailable {}

/** What the table of the project says for a role in a change. What is said later wins. */
export const modelOf = Effect.fnUntraced(function*(address: Address, role: TeamRole, change: ChangeName | null) {
  const records = yield* Records
  const project = (yield* records.get("project")).value.header
  const parts = parseAddress(address)
  const facts = change === null ? undefined : (yield* (yield* Stages).of(change)).facts
  const asked = parts.role === "researcher" ? (yield* records.find("research", parts.research))?.value.header : undefined
  if (asked?.model === "other") {
    const other = secondOpinion(project, asked.asked_by)
    if (other === undefined) return yield* new Unavailable({ needs: address, says: `project.yaml has no other model than the one of ${asked.asked_by}` })
    return { model: other.model, effort: other.effort, pool: other.pool }
  }
  const row = roleRow(project, role, "line" in parts ? parts.line : facts?.change?.line)
  if (row === undefined) return yield* new MissingModelRow({ needs: address, says: `project.yaml has no model for ${role}` })
  const choices: Array<RoleChoice | undefined> = []
  if (facts?.change !== undefined) {
    const { kind, touches } = facts.change
    choices.push(row.by_kind?.[kind])
    if (facts.highRisk || facts.submittedDanger) choices.push(row.by_danger)
    else if (row.by_danger !== undefined && touches !== "unknown") {
      const danger = dangerOf(yield* records.mstackYaml())
      if (pathsThatMeet(touches, danger).length > 0) choices.push(row.by_danger)
    }
  }
  const { effort, model, pool } = choices.reduce<{ readonly model: string; readonly effort: typeof row.effort; readonly pool: typeof row.pool }>(
    (now, one) => ({ ...now, ...(one?.model === undefined ? {} : { model: one.model }), ...(one?.effort === undefined ? {} : { effort: one.effort }) }),
    row
  )
  return { model, effort, pool }
})
