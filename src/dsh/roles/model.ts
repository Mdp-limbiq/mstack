import type { Context as Cordis } from "@deepseek-ai/cordis"
import type { AgentOptions } from "@deepseek-ai/dsh-agent"
import { ReasoningEffortId } from "@deepseek-ai/dsh-llm"
import { stretchOf } from "../../core/accounts/compaction.ts"
import type { AccountId } from "../../core/schema/ids.ts"
import type { Need } from "../../core/services/capabilities.ts"
import type { SessionPlan } from "../../core/services/host.ts"
import { credentialsOf } from "../accounts/credentials.ts"
import { routeOf } from "../accounts/routes.ts"
import { answerIn, presetName } from "../profile/presets.ts"
import { untilThereIsAWay } from "./way.ts"

/** What dsh is told of a session, once it said that its account has that model with that effort. */
export interface Chosen {
  readonly options: AgentOptions & { readonly provider: string; readonly model: string; readonly reasoningEffort: ReasoningEffortId }
  readonly preset: string
  readonly seesImages: boolean
}

/** dsh opens a session with any name of model and any effort, and says that it has none only in the first turn. */
export const chooseModel = async (dsh: Cordis, plan: Pick<SessionPlan, "account" | "model" | "effort" | "role">): Promise<Chosen> => {
  const { account, model } = plan
  const credentials = credentialsOf(dsh)
  const its = await credentials.providerOf(account)
  const provider = routeOf(its)
  const reasoningEffort = ReasoningEffortId(plan.effort)
  await untilThereIsAWay(dsh, provider)
  return credentials.within(account, async () => {
    if (!await dsh.llm.isModelInCatalog(provider, model)) throw new Error(`the account ${account} has no model ${model}`)
    await dsh.llm.resolveCallConfig({ provider, model, reasoningEffort })
    const { context, defaultMaxTokens, inputModalities } = await dsh.llm.resolveModelInfo(provider, model)
    if (context === undefined) throw new Error(`dsh does not know the window of ${model}`)
    return {
      options: { provider, model, reasoningEffort, maxTokens: answerIn(defaultMaxTokens) },
      preset: presetName(plan.role, context.contextWindow, stretchOf(its.cache)),
      seesImages: inputModalities?.includes("image") === true
    }
  })
}

const webTool = "@deepseek-ai/dsh-tool-web"

/** The tools that dsh would give to a session, as they are before there is one. */
export const toolsBefore = async (dsh: Cordis, { options: { provider }, preset }: Chosen, account: AccountId): Promise<ReadonlyArray<string>> => {
  const scope = await dsh.agentPresets.acquireScope(preset)
  try {
    const tools = dsh.tools.getAll(scope.key).map(({ name }) => name)
    // dsh shows this one to each agent apart, once the way to its model can use it
    const its = (await dsh.agentPresets.compositionInventory()).find(({ id }) => id === preset)
    const hasWeb = its !== undefined && "rows" in its && its.rows.some(({ enabled, moduleName }) => moduleName === webTool && enabled === true)
    const isReady = hasWeb && await credentialsOf(dsh).within(account, () => dsh.web.fetchReady(provider))
    return isReady ? [...tools, "web_fetch"] : tools
  } finally {
    await scope[Symbol.asyncDispose]()
  }
}

/** By the tools that dsh gives it, by its model, and by what `fromServers` says of the tools of MCP: mcp.ts. */
export const hasOf = (tools: ReadonlyArray<string>, { seesImages }: Pick<Chosen, "seesImages">, fromServers: ReadonlyArray<Need>): ReadonlySet<Need> => {
  const has: Array<Need> = [...fromServers]
  if (tools.includes("subagent")) has.push("subagents")
  if (tools.includes("web_fetch")) has.push("web")
  if (seesImages) has.push("image-input")
  return new Set(has)
}
