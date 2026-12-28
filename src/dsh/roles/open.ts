import type { Agent } from "@deepseek-ai/dsh-agent"
import type { ToolServer } from "../../core/capabilities/index.ts"
import type { Need } from "../../core/services/capabilities.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import type { Seen } from "./events.ts"

/** A session of mstack that dsh has. */
export interface Open {
  readonly plan: SessionPlan
  readonly agent: Agent
  readonly end: () => Promise<void>
  readonly seen: Seen
  readonly has: ReadonlySet<Need>
  /** The ones that it has open, of its own. */
  readonly servers: ReadonlyArray<ToolServer>
}

/** By the id of the session, that is the same one in dsh. */
export type OpenSessions = Map<string, Open>
