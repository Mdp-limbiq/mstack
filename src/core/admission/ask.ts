import type { PriorityClass } from "../schema/duties.ts"
import type { AccountId, ProjectName, Time } from "../schema/ids.ts"
import type { SlotPurpose } from "../schema/tables/index.ts"
import type { Rank } from "../services/admission.ts"

/** What is shared out, each with its own line: the checks, the products that run, and the turns of each account. */
export interface Kind {
  readonly purpose: SlotPurpose
  /** Only of a session. */
  readonly account: AccountId | null
}

/** One that asks, as the line compares it with the others. */
export interface Asker extends Kind, Rank {
  readonly project: ProjectName
  readonly class: PriorityClass
  readonly promote_minutes?: number
  readonly since: Time
}
