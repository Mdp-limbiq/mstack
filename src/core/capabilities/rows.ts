import type { Need } from "../services/capabilities.ts"
import type { TeamRole, Time } from "../schema/ids.ts"
import type { Project } from "../schema/records/project.ts"
import { roleRow } from "../schema/records/project.ts"
import type { Capability } from "../services/capabilities.ts"
import type { KeptRole, KeptServer } from "./kept.ts"
import type { ToolServer } from "./servers.ts"

/** What dsh and its model give, that a project does not name. */
export const ofDsh = ["subagents", "web", "image-input"] as const satisfies ReadonlyArray<Need>

const isOfDsh = (name: Need): boolean => (ofDsh as ReadonlyArray<Need>).includes(name)

/** Nobody knows yet whether it is there, so it is not missing. */
export const isUnasked = ({ name, version }: Pick<Capability, "name" | "version">): boolean => isOfDsh(name) && version === undefined

export interface Known {
  readonly project: Project
  readonly now: Time
  /** The version of dsh that is installed. */
  readonly dsh: string
  readonly servers: ReadonlyArray<readonly [ToolServer, KeptServer]>
  /** What dsh answered of a role, or undefined when nobody asked it. */
  readonly role: KeptRole | undefined
  readonly must: ReadonlySet<Need>
}

const ofHost = (name: TeamRole, { dsh, now, project, role }: Known): ReadonlyArray<Capability> => {
  const model = roleRow(project, name)?.model
  if (model === undefined) return []
  if (role?.model !== model || role.version !== dsh) {
    const says = `dsh ${dsh} was not asked yet with the model ${model}: it answers when this role opens a session`
    return ofDsh.map((need) => ({ role: name, name: need, there: false, version: undefined, says, asked_at: now }))
  }
  return ofDsh.map((need) => ({
    role: name,
    name: need,
    there: role.has.includes(need),
    version: role.version,
    says: `dsh ${role.has.includes(need) ? "gives" : "does not give"} it to a session with the model ${model}`,
    asked_at: role.asked_at
  }))
}

/** Several services are one need: it is there when one of them is. */
const ofServers = (role: TeamRole, servers: Known["servers"]): ReadonlyArray<Capability> =>
  [...Map.groupBy(servers.filter(([{ roles }]) => roles.includes(role)), ([{ need }]) => need)].map(([name, its]) => {
    const versions = its.flatMap(([, { version }]) => version === undefined ? [] : [version])
    return {
      role,
      name,
      there: its.some(([, { there }]) => there),
      version: versions.length === 0 ? undefined : versions.join(", "),
      says: its.map(([, { says }]) => says).join(". "),
      asked_at: its.map(([, { asked_at }]) => asked_at).toSorted()[0]!
    }
  })

export const rowsOf = (role: TeamRole, known: Known): ReadonlyArray<Capability> => {
  const rows = [...ofHost(role, known), ...ofServers(role, known.servers)]
  const named = new Set(rows.map(({ name }) => name))
  return [
    ...rows,
    ...[...known.must].filter((need) => !named.has(need) && !isOfDsh(need)).map((name) => ({
      role,
      name,
      there: false,
      version: undefined,
      says: `the product needs it, and \`capabilities.${name}\` of the project gives none to this role`,
      asked_at: known.now
    }))
  ]
}
