import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { Agent } from "@deepseek-ai/dsh-agent"

/**
 * Ends a subagent, with its parent or without it: dsh takes it out of memory once it is idle with nothing to read. It waits
 * for that, because until then dsh has it and may go on with it.
 */
export const endChild = async (dsh: Cordis, its: Agent) => {
  if (dsh.agents.get(its.id) === undefined) return
  its.cancel({ kind: "parent" })
  await new Promise<void>((resolve) => {
    const forget = dsh.on("agent/disposed", ({ agent }) => {
      if (agent.id !== its.id) return
      forget()
      // In this same step dsh takes it off its parent and tells the end to who started it, and only then it is over
      setImmediate(resolve)
    })
  })
}

/**
 * dsh starts an agent with any preset or with none, and one with none has every tool of the profile. An error here ends it
 * before its first request.
 */
export const closeStrangers = (dsh: Cordis) =>
  dsh.on("agent/created", async ({ agent }) => {
    const preset = dsh.agentPresets.composedPreset(agent.ctx)
    if (preset === undefined) throw new Error(`the session ${agent.id} has no preset of mstack`)
    if (agent.session.header.parentSession !== undefined && !preset.startsWith("scout-")) {
      throw new Error(`the subagent ${agent.id} has the preset ${preset}, and it can only be a scout`)
    }
    return undefined
  })
