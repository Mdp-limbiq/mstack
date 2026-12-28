import { Effect } from "effect"
import { runbooksOfAll } from "../infrastructure/set-up.ts"
import type { TeamRole } from "../schema/ids.ts"
import { productLines, roleRow } from "../schema/records/project.ts"
import type { Project } from "../schema/records/project.ts"
import { Records } from "../services/records.ts"
import { inline } from "./words.ts"

/** The ones that every project has, and the ones that somebody asked something of. */
const usedRoles = Effect.fnUntraced(function*(project: Project) {
  const records = yield* Records
  const kinds = [["researcher", "research"], ["architect", "architecture"], ["operator", "runbook"]] as const
  const asked = yield* Effect.filter(kinds, ([, kind]) => Effect.map(records.list(kind), (all) => all.some(({ id }) => kind !== "runbook" || !runbooksOfAll.includes(id))))
  return [
    "general-cto",
    "infrastructure-cto",
    "line-cto",
    "writer",
    "reviewer",
    ...asked.map(([role]) => role),
    ...(project.started_on === undefined ? [] : ["product" as const])
  ] satisfies ReadonlyArray<TeamRole>
})

/** Which ones have no model. A role with a row for each line has one. */
const withoutModel = (project: Project, roles: ReadonlyArray<TeamRole>) =>
  roles.filter((role) => {
    const lines = role === "line-cto" ? productLines(project) : project.lines
    return lines.some((line) => roleRow(project, role, line) === undefined)
  })

export const rolesWithoutModel = Effect.fnUntraced(function*(project: Project) {
  return withoutModel(project, yield* usedRoles(project))
})

const auditTeam: ReadonlyArray<TeamRole> = ["general-cto", "architect", "infrastructure-cto"]

/** Before the first request the smallest team is asked for first: an audit starts with it, and the rest waits for its report. */
export const modelsNow = Effect.fnUntraced(function*(project: Project, isStarted: boolean) {
  const missing = yield* rolesWithoutModel(project)
  const first = isStarted ? missing : withoutModel(project, auditTeam)
  const later = isStarted ? [] : missing.filter((role) => !auditTeam.includes(role))
  return [
    ...(first.length === 0 ? [] : [`The owner still needs to choose a model for ${inline(first, Infinity)}.`]),
    ...(later.length === 0 ? [] : [`No model yet for ${inline(later, Infinity)}: the owner chooses now in a new project, and after the audit's report in one that exists.`])
  ].join(" ")
})
