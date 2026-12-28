import type { Context as Cordis } from "@deepseek-ai/cordis"
import type {} from "@deepseek-ai/cordis-plugin-loader"
import type {} from "@deepseek-ai/dsh-agent-preset-registry"
import type {} from "@deepseek-ai/dsh-compaction"
import type {} from "@deepseek-ai/dsh-goal"
import type {} from "@deepseek-ai/dsh-jobs"
import type {} from "@deepseek-ai/dsh-llm"
import type {} from "@deepseek-ai/dsh-permission-presets"
import type {} from "@deepseek-ai/dsh-sandbox"
import type {} from "@deepseek-ai/dsh-sandbox-policy"
import type {} from "@deepseek-ai/dsh-session"
import type {} from "@deepseek-ai/dsh-session-projection"
import type {} from "@deepseek-ai/dsh-subagent"
import type {} from "@deepseek-ai/dsh-system-prompt"
import type {} from "@deepseek-ai/dsh-token-meter"
import type {} from "@deepseek-ai/dsh-tools"
import type {} from "@deepseek-ai/dsh-web"
import { Context, Effect } from "effect"
import { Unavailable } from "../../core/schema/errors.ts"

/**
 * What the plugin waits for before it loads. `schedule` is not one: a plugin that waits for it answers too late for what
 * is due at the start.
 */
export const inject = [
  "agents",
  "agentPresets",
  "credentials",
  "goals",
  "jobs",
  "llm",
  "loader",
  "permissionPresets",
  "sandbox",
  "sandboxPolicy",
  "sessionProjections",
  "sessions",
  "subagents",
  "tokenMeter",
  "tools",
  "web"
]

/** The context of the plugin, with all that `inject` names. The one of an agent has less. */
export class Dsh extends Context.Service<Dsh, Cordis>()("mstack/Dsh") {}

const reasonOf = (error: unknown) => error instanceof Error ? error.message : String(error)

/** A call to dsh, whose failure is that it could not. */
export const ask = <A>(what: string, call: () => A | PromiseLike<A>): Effect.Effect<A, Unavailable> =>
  Effect.tryPromise({
    // A call that throws at once is a failure like any other
    try: () => new Promise<A>((resolve) => resolve(call())),
    catch: (error) => new Unavailable({ needs: `dsh: ${what}`, says: reasonOf(error) || "it gave no reason" })
  })
