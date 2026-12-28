import type { Context as Cordis } from "@deepseek-ai/cordis"
import { existsSync, rmSync } from "node:fs"
import { join } from "node:path"
import { mstackPlugin } from "../../../src/dsh/supervisor/plugin.ts"
import type { PluginConfig } from "../../../src/dsh/profile/write.ts"
import { loadProgram } from "../../../src/programs/index.ts"
import { layerParts } from "../layer.ts"
import { cutFile } from "../cut-dsh.ts"
import type { CutOfDsh } from "../cut-dsh.ts"

// The plugin as dsh loads it, in a dsh that dies, or fails, at one moment between taking a message and asking a model.

const plugin = mstackPlugin({ layer: layerParts, load: loadProgram })
export const { inject, name } = plugin

const die = () => process.kill(process.pid, "SIGKILL")

const cutsIn = (dsh: Cordis, folder: string) => {
  /** Once. */
  const isNow = (where: CutOfDsh) => {
    const file = join(folder, cutFile(where))
    if (!existsSync(file)) return false
    rmSync(file)
    return true
  }
  dsh.on("agent/inbox/inserted", () => {
    // dsh writes its log a moment later
    if (isNow("dies before it is saved")) die()
  })
  dsh.on("agent/pre-step", async ({ agent }, next) => {
    if (isNow("dies before the step")) {
      await dsh.sessions.flush(agent.session)
      die()
    }
    if (isNow("fails before the step")) throw new Error("on purpose, before the step")
    return next()
  }, { prepend: true })
  dsh.on("agent/request", async ({ agent }, next) => {
    if (isNow("dies in the step")) {
      await dsh.sessions.flush(agent.session)
      die()
    }
    if (isNow("fails in the step")) throw new Error("on purpose, in the step")
    return next()
  })
}

export const apply = async (dsh: Cordis, config: PluginConfig) => {
  cutsIn(dsh, config.folder)
  await plugin.apply(dsh, config)
}
export { accounts, guides, search, shell } from "../../../src/dsh/index.ts"
