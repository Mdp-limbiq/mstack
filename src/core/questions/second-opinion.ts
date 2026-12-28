import { parseAddress, roleOf } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import type { TeamRole } from "../schema/ids.ts"
import { roleRow } from "../schema/records/index.ts"
import type { Project, RoleRow } from "../schema/records/project.ts"

/** What the table of the project says that an address works with. The owner's chat has no row. */
export const modelOfAsker = (project: Project, asker: Address): string | undefined => {
  const parts = parseAddress(asker)
  return roleRow(project, roleOf(asker) as TeamRole, "line" in parts ? parts.line : undefined)?.model
}

/**
 * The row of who answers a question with `model: other`: one whose model is not the one of who asks. The one of the
 * researcher when it is another one already, then the one of the reviewer, that is another one than the writer's, and then
 * any. Undefined: the project has no other model, and nobody can give a second opinion.
 */
export const secondOpinion = (project: Project, asker: Address): RoleRow | undefined => {
  const own = modelOfAsker(project, asker)
  return [roleRow(project, "researcher"), roleRow(project, "reviewer"), ...Object.values(project.roles)].find((row) => row !== undefined && row.model !== own)
}
