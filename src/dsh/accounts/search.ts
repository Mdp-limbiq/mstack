import type { Context as Cordis } from "@deepseek-ai/cordis"
import type {} from "@deepseek-ai/dsh-agent"
import { WebError } from "@deepseek-ai/dsh-web"
import type { WebSearchRequest, WebSearchResult } from "@deepseek-ai/dsh-web"
import { Effect, Redacted } from "effect"
import { costOfRequest } from "../../core/accounts/monthly.ts"
import type { UsedNow } from "../../core/accounts/monthly.ts"
import type { Provider } from "../../core/schema/machine/index.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { credentialsOf } from "./credentials.ts"
import { mayAsk } from "./keys.ts"
import { bearerOf, renewOf } from "./pi.ts"
import { routeOf } from "./routes.ts"
import { interactions } from "./search/interactions.ts"
import { messages } from "./search/messages.ts"
import { responses } from "./search/responses.ts"
import { SearchRefused } from "./search/shape.ts"
import type { Found, Search } from "./search/shape.ts"

// `web_search` of dsh, through the provider of the session that asks: with its account, its model and the search that the
// provider has of its own. So a search is with nobody that the owner did not choose, and what it costs is of the same month.

/** What a provider charges for each search is in its row. */
interface Served {
  readonly search: Search
  readonly usd: number
}

/** By the name of the provider in its adapter. */
const served: Readonly<Record<string, Search>> = {
  openai: responses("https://api.openai.com/v1"),
  anthropic: messages("https://api.anthropic.com/v1"),
  deepseek: messages("https://api.deepseek.com/anthropic/v1", { thinking: { type: "disabled" } }),
  google: interactions("https://generativelanguage.googleapis.com/v1beta")
}
export const servedOf = ({ reached_by, search }: Pick<Provider, "reached_by" | "search">): Served | undefined => {
  const its = served[reached_by.provider]
  return search === false || its === undefined ? undefined : { search: its, usd: search.usd }
}

/** The name that the profile has for `web.searchProvider`. */
export const searchName = "mstack"

const longest = 55_000
const refuse = (says: string, code: string) => new WebError(says, code)

export const name = "mstack-search"
export const inject = ["web", "agents", "credentials"]

export const apply = (dsh: Cordis): void => {
  const credentials = credentialsOf(dsh)

  const ask = async ({ query }: WebSearchRequest, stopped: AbortSignal | undefined): Promise<Found> => {
    const agent = dsh.agents.currentInitiator()
    const account = agent === undefined ? undefined : credentials.accountOf(agent.id)
    const model = agent?.model.current()?.model
    if (agent === undefined || account === undefined || model === undefined) throw refuse("only a session of mstack searches the web", "WEB_PROVIDER_UNAVAILABLE")
    const { account: its, provider } = await credentials.run(Effect.flatMap(Accounts, (accounts) => accounts.now(account)))
    const how = servedOf(provider)
    if (how === undefined) throw refuse(`mstack has no search of the web with ${provider.id}`, "WEB_PROVIDER_UNAVAILABLE")
    const may = await credentials.run(mayAsk(account, model))
    if (may._tag === "Over" || may._tag === "No") throw refuse(may.says, "WEB_PROVIDER_UNAVAILABLE")

    const signal = AbortSignal.any([...(stopped === undefined ? [] : [stopped]), AbortSignal.timeout(longest)])
    for (let isAgain = false;; isAgain = true) {
      const credential = await credentials.run(Effect.flatMap(Credentials, (all) => all.current(its, renewOf(provider))))
      let cost = 0
      const spent = (used: UsedNow, searches: number) => {
        credentials.searched(agent.id, used, searches)
        if (may._tag === "Counted") cost += costOfRequest(used, may.price) + searches * how.usd
      }
      try {
        return await how.search({ key: Redacted.value(bearerOf(provider, credential)), model, query, signal, spent })
      } catch (error) {
        // A sign-in of an hour may have ended before its hour. A key has nothing to renew
        if (!(error instanceof SearchRefused) || error.status !== 401 || isAgain || provider.sign_in === "key") throw error
        await credentials.run(Effect.flatMap(Credentials, (all) => all.refused(its, credential)))
      } finally {
        // Also of one that failed or that was cut: its provider charges what it said that it used
        if (may._tag === "Counted") await credentials.paySearch(may.key, cost)
      }
    }
  }

  dsh.web.registerSearchProvider({
    id: searchName,
    title: "The provider of each session",
    available: () => true,
    /** By the way to the model, that is all that dsh says. Two rows of the same way may differ, and then the search says no. */
    ready: async (route) => {
      const providers = await credentials.run(Effect.flatMap(Accounts, (accounts) => accounts.providers))
      return providers.some((one) => routeOf(one) === route && servedOf(one) !== undefined)
    },
    search: async (request, signal): Promise<WebSearchResult> => {
      try {
        const { content, sources } = await ask(request, signal)
        return { ...(content === "" ? {} : { content }), sources, truncated: false }
      } catch (error) {
        if (signal?.aborted === true || error instanceof WebError) throw error
        throw new WebError(`the search did not work: ${error instanceof Error ? error.message : String(error)}`, "WEB_REQUEST_FAILED")
      }
    }
  })
}
