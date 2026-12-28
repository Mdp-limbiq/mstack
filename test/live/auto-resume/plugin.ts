import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { UserMessage } from "@deepseek-ai/dsh-llm"
import { appendFileSync } from "node:fs"
import type { PluginConfig } from "../../../src/dsh/profile/write.ts"
import { mstackPlugin } from "../../../src/dsh/supervisor/plugin.ts"
import { loadProgram } from "../../../src/programs/index.ts"
import { layerParts } from "../../path/layer.ts"
import type { Line, Listed } from "./lines.ts"

// The plugin of mstack as it is, and before it one that only writes what each session does. A listener that was put later
// would not see what the package does while the profile loads.

const its = mstackPlugin({ layer: layerParts, load: loadProgram })
export const { inject, name } = its
export { accounts, guides, search, shell } from "../../../src/dsh/index.ts"

const textOf = ({ content }: UserMessage) => content.flatMap((part) => part.type === "text" ? [part.text] : []).join("\n")

const record = (dsh: Cordis, file: string) => {
  const write = (line: Line | Listed) => appendFileSync(file, `${JSON.stringify(line)}\n`)
  dsh.on("agent/created", async ({ agent, source }) =>
    void write({ session: agent.id, what: "agent", source: String(source), preset: dsh.agentPresets.composedPreset(agent.ctx) ?? null }))
  dsh.on("session/event", (session, { data, type }) => {
    const what = { session: session.id }
    if (type === "turn/start") write({ ...what, what: "turn", turn: data.turn })
    if (type === "turn/end") {
      const { reason } = data
      write({ ...what, what: "end", turn: data.turn, reason: reason.kind, says: reason.kind === "error" ? `${reason.error.code}: ${reason.error.message}` : null })
    }
    if (type === "user/message") write({ ...what, what: "message", from: data.source.kind, text: textOf(data) })
  })
  // Never called when the package is not there
  dsh.inject(["sessionAutoResume"], (its) => {
    const stopped = new AbortController()
    its.effect(() => () => stopped.abort())
    void (async () => {
      for await (const { items } of its.sessionAutoResume.watch(stopped.signal)) {
        write({ what: "listed", items: items.map(({ sessionId, status }) => ({ session: sessionId, status })) })
      }
    })()
  })
}

export const apply = async (dsh: Cordis, config: PluginConfig) => {
  const file = process.env["TRIAL_LINES"]
  if (file !== undefined) record(dsh, file)
  await its.apply(dsh, config)
}
