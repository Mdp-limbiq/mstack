import type { Context as Cordis } from "@deepseek-ai/cordis"

const longest = 20_000

const waited = new Set<string>()

/**
 * Until dsh has the way to those models. Its loader says that it ended loading a moment before the last plugins are there,
 * and a session that comes back in that moment would be ended, with its conversation, for a model that is not missing.
 * It looks again and again: in that moment the plugin of mstack may not listen to dsh either. Only once for each way, so
 * that one that never comes does not hold every turn.
 */
export const untilThereIsAWay = async ({ llm }: Pick<Cordis, "llm">, provider: string, most = longest) => {
  const until = Date.now() + most
  while (!waited.has(provider) && !llm.listProviders().some(({ id }) => id === provider)) {
    if (Date.now() >= until) waited.add(provider)
    else await new Promise((resolve) => setTimeout(resolve, 50))
  }
}
