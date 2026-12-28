import { Effect } from "effect"
import type { Provider } from "../../core/schema/machine/index.ts"
import { loadLibrary } from "./pi.ts"

// The ways to a model that dsh has: one for each name that an adapter knows, and not one for each account. Two accounts
// of a provider go the same way with another key, so changing the account changes nothing else of a session.

/** A server that no adapter knows, with all that has to be said of it. */
export interface OwnServer {
  readonly api: "anthropic-messages" | "openai-responses"
  readonly baseURL: string
  readonly models: ReadonlyArray<{
    readonly id: string
    readonly contextWindow: number
    readonly maxTokens: number
    readonly efforts: ReadonlyArray<string>
  }>
}

export interface Route {
  /** What dsh calls it: the `provider` of a request. */
  readonly name: string
  readonly adapter: Provider["reached_by"]["adapter"]
  readonly own?: OwnServer
}

/** dsh's own adapters have a name of theirs. */
const namesInDsh: Readonly<Record<string, string>> = { deepseek: "deepseek-official" }

export const routeOf = ({ reached_by: { adapter, provider } }: Pick<Provider, "reached_by">): string =>
  adapter === "dsh" ? namesInDsh[provider] ?? provider : provider

const prefix = "MSTACK_ACCOUNT_OF_"

/**
 * The name with which a route asks for its key. It is always given: without one the library looks for a key by itself, in
 * the environment. It is of no variable: `MstackCredentials` answers it.
 */
export const keyNameOf = (route: string) => `${prefix}${route.toUpperCase().replaceAll(/[^A-Z0-9]/g, "_")}`
export const isKeyName = (name: string) => name.startsWith(prefix)

/** Of every provider that is known, also with no account yet: one that is opened later works with no restart. */
export const routesOf = Effect.fnUntraced(function*(providers: ReadonlyArray<Provider>, own: Readonly<Record<string, OwnServer>> = {}) {
  const known = new Set((yield* loadLibrary("providers/all")).builtinProviders().map(({ id }) => id))
  const routes = new Map<string, Route>()
  for (const provider of providers) {
    const { adapter, provider: at } = provider.reached_by
    const name = routeOf(provider)
    const server = own[name]
    if (server !== undefined) routes.set(name, { name, adapter: "pi-ai", own: server })
    else if (adapter === "dsh" ? at in namesInDsh : known.has(at)) routes.set(name, { name, adapter })
    else yield* Effect.logWarning(`${provider.id}: this version of dsh does not know how to reach ${at}`)
  }
  return [...routes.values()]
})

const inDsh = async () => (await import("@deepseek-ai/dsh-llm-deepseek")).resolveAdapterOptions({}).models

/** The sizes of window of the models that these ways reach, from the smallest. */
export const windowsOf = Effect.fnUntraced(function*(routes: ReadonlyArray<Route>) {
  const { getBuiltinModels } = yield* loadLibrary("providers/all")
  const sizes = yield* Effect.forEach(routes, ({ adapter, name, own }) =>
    own !== undefined
      ? Effect.succeed(own.models.map(({ contextWindow }) => contextWindow))
      : adapter === "dsh"
      ? Effect.map(Effect.promise(inDsh), (models) => models.flatMap(({ contextWindow }) => contextWindow ?? []))
      : Effect.succeed(getBuiltinModels(name as never).map(({ contextWindow }) => contextWindow)))
  return [...new Set(sizes.flat())].sort((a, b) => a - b)
})
