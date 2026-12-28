import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { Session } from "@deepseek-ai/dsh-session"
import type {} from "@deepseek-ai/dsh-session-projection"
import type {} from "@deepseek-ai/dsh-session-stats/types"
import type { SessionTimes } from "../../core/services/host.ts"

/** The ones of `dsh-session-stats`, from all the log of the session. Undefined when that plugin did not load. */
export const timesOf = (dsh: Cordis, session: Session): SessionTimes | undefined => {
  const { sessionStats } = dsh.sessionProjections.getProjections(session, ["sessionStats"]).values
  if (sessionStats === undefined) return undefined
  const { llmMs, toolMs, ttftMs, ttftSteps } = sessionStats
  return { llm_ms: llmMs, tool_ms: toolMs, ttft_ms: ttftMs, ttft_steps: ttftSteps }
}
