import type { Context } from "@deepseek-ai/cordis"
import type { ToolExecution } from "@deepseek-ai/dsh-tools"
import type {} from "@deepseek-ai/dsh-working-directory"
import { isAbsolute } from "node:path"
import { heldPlaces, whyNotSearch } from "./denied.ts"

export const name = "mstack-search"
export const inject = ["tools", "workingDirectory"]

/** The tools that start ripgrep. `programs.ts` closes the secrets to it, and this says why before it starts. */
const searches = new Set(["grep", "glob"])

/** Where the search starts. The text is joined and not worked out: `link/..` is where the link leads, and not here. */
export const searchedPath = (folder: string, asked: unknown): string =>
  typeof asked !== "string" ? folder : isAbsolute(asked) ? asked : `${folder}/${asked}`

/** Refuses a search in a folder that is closed, and in one that has it somewhere inside. */
export const apply = (ctx: Context): void => {
  const places = heldPlaces()
  ctx.tools.guard((execution: Readonly<ToolExecution>) => {
    if (!searches.has(execution.name)) return undefined
    const { agent } = execution
    const folder = agent === undefined ? process.cwd() : ctx.workingDirectory.get(agent.session)
    const asked = (execution.arguments as { readonly path?: unknown } | undefined)?.path
    const reason = whyNotSearch(searchedPath(folder, asked), places())
    return reason === undefined ? undefined : `cannot search in "${typeof asked === "string" ? asked : folder}": ${reason}`
  })
}
