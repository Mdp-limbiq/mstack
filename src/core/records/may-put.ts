import type { Caller } from "../program/caller.ts"
import type { writtenByPrograms } from "../program/contracts/record.ts"
import { Refused } from "../schema/errors.ts"
import { canonical } from "../schema/hash.ts"
import type { TeamRole } from "../schema/ids.ts"
import { infrastructureLine } from "../schema/records/project.ts"
import type { RecordKindName, RoleRow } from "../schema/records/index.ts"
import type { ValueOf } from "../services/records.ts"

// Who writes which record with `record put`.

type Item = ValueOf<"backlog">
type Project = ValueOf<"project">
type Runbook = ValueOf<"runbook">
type Writer = TeamRole | "supervisor"

const withTheirProgram: Readonly<Record<(typeof writtenByPrograms)[number], string>> = {
  change: "`open`, `merge` and `abandon`",
  request: "`request`",
  decision: "`ask-owner` and `answer`",
  notice: "`notify-owner`",
  pending: "`pending give`, `pending done` and `pending drop`",
  architecture: "`architecture ask`, `architecture submit`, `review --architecture`, `architecture decide` and `architecture drop`",
  "architecture-target": "`architecture decide`, with the text that its architect gave to `architecture submit`, and `architecture move`",
  "architecture-stage": "`architecture decide`, with the text that its architect gave to `architecture submit`, and `architecture move`",
  research: "`research ask` and `research answer`",
  release: "`release propose`, `release approve` and `infrastructure read`",
  product: "`product answer`",
  "product-ask": "`product ask` and `product answer`",
  "product-round": "older versions of mstack only"
}

const whole: { readonly [K in RecordKindName]?: ReadonlyArray<Writer> } = {
  project: ["general-cto"],
  milestones: ["general-cto"],
  // Of the infrastructure CTO, only the ones of its area
  runbook: ["general-cto", "infrastructure-cto"],
  costs: ["general-cto", "documenter"],
  system: ["general-cto", "documenter"],
  rules: ["general-cto", "line-cto"],
  // Only the one whose architecture works on it: `heldOfPoint`
  "architecture-point": ["architect"],
  credentials: ["infrastructure-cto"],
  "infrastructure-state": ["infrastructure-cto"]
}

const refuse = (says: string, satisfy: string) => new Refused({ rule: "not-your-record", says, satisfy })

/** Only the owner changes the table, even for a line that does not exist yet. */
const refuseRoles = (address: string, before: Project | undefined, after: Project): Refused | undefined => {
  const was: Readonly<Record<string, RoleRow>> = before?.header.roles ?? {}
  const now: Readonly<Record<string, RoleRow>> = after.header.roles
  const keys = new Set([...Object.keys(was), ...Object.keys(now)])
  const changed = [...keys].filter((key) => canonical(was[key]) !== canonical(now[key])).sort()
  return changed.length === 0 ? undefined : refuse(
    `${address} does not change the model, the effort or the pool of a role, and this changes \`roles\` in ${changed.join(", ")}`,
    "Leave `roles` as it is. Propose the change to the owner with `ask_owner`: the owner's side sets it with `mstack account model`, with the owner's words"
  )
}

/** An item goes from what it was to what it will be, and both have to be of who writes. */
const refuseItem = (role: Writer, address: string, before: Item | undefined, after: Item): Refused | undefined => {
  if (role === "general-cto") return undefined
  const items = [before, after].filter((one) => one !== undefined)
  if (role === "line-cto" && items.every(({ header }) => `line-cto/${header.line}` === address)) return undefined
  if (role === "infrastructure-cto" && items.every(({ header }) => header.line === infrastructureLine)) return undefined
  if (items.every(({ header }) => header.state === "proposed")) return undefined
  return refuse(
    role === "line-cto" || role === "infrastructure-cto" ? `${after.header.id} is not of the line of ${address}` : `${address} only proposes items`,
    "Write it with `state: proposed`. The CTO of its line opens it or drops it"
  )
}

/** Its area is of who writes it, before and after: nobody takes the one of another area by calling it its own. */
const refuseRunbook = (address: string, before: Runbook | undefined, after: Runbook): Refused | undefined => {
  const other = [before, after].find((one) => one !== undefined && one.header.area !== "infrastructure")
  return other === undefined ? undefined : refuse(`${address} writes only the runbooks of the area \`infrastructure\`, and this one is of \`${other.header.area}\``, "Tell the general CTO, with `send`, what it has to say")
}

export const refuseWriter = (
  caller: Caller,
  kind: RecordKindName,
  before: ValueOf<RecordKindName> | undefined,
  after: ValueOf<RecordKindName>
): Refused | undefined => {
  if (kind === "note") return undefined
  if (kind in withTheirProgram) {
    return refuse(`a \`${kind}\` is not written with \`record put\``, `It is written by: ${withTheirProgram[kind as keyof typeof withTheirProgram]}`)
  }
  const role = caller._tag === "Role" ? caller.role : "supervisor"
  const address = caller._tag === "Role" ? caller.address : "supervisor"
  if (kind === "backlog") return refuseItem(role, address, before as Item | undefined, after as Item)
  if (kind === "runbook" && role === "infrastructure-cto") return refuseRunbook(address, before as Runbook | undefined, after as Runbook)
  if (!whole[kind]!.includes(role)) return refuse(`${address} does not write \`${kind}\``, `It is written by: ${whole[kind]!.join(", ")}`)
  return kind === "project" ? refuseRoles(address, before as Project | undefined, after as Project) : undefined
}
