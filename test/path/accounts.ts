import { Effect, Redacted } from "effect"
import { join } from "node:path"
import { printYaml } from "../../src/core/schema/codec.ts"
import type { Account, Accounts, Provider, Providers } from "../../src/core/schema/machine/index.ts"
import { Credentials } from "../../src/core/services/accounts.ts"
import { Files } from "../../src/core/services/platform.ts"
import type { World } from "../support/world.ts"
import { layerComputer } from "./computer.ts"

// The accounts of the computer of a test: two keys of a server that is a script, kept as the owner has theirs.

/** What dsh calls the way to the scripted server. */
export const route = "path-test"

export const provider: typeof Providers.Encoded["providers"][number] = {
  id: "path-key",
  reached_by: { adapter: "pi-ai", provider: route },
  sign_in: "key",
  paid: "use",
  active_accounts: null,
  consent: [],
  renew_minutes: null,
  left: null,
  left_why: "it is a script",
  spent: { codes: ["the_end_of_the_month"], back_at: "unknown", ask_again_minutes: 30 },
  runs_on: ["local"],
  credential: "key",
  search: false,
  cache: { read: null, write: null },
  prices: null,
  source: { terms: "a script" },
  read: "2026-12-23",
  tried: null
}

export const keys = { main: "not-a-key", second: "not-another-key" } as const

const accounts: typeof Accounts.Encoded = {
  format: "2.0",
  accounts: Object.keys(keys).map((id) => ({ id, provider: provider.id, identity: `${id[0]}***@example.com`, key: `file:${id}`, consent: {} })),
  pools: { main: { account: "main", projects: "all" }, second: { account: "second", projects: "all" } }
}

/** As `account add` does. The dsh that are running have it with no restart. */
export const keepKey = (mstackHome: string, id: string, key: string) =>
  Effect.flatMap(Credentials, (credentials) =>
    credentials.keep({ id, key: `file:${id}` } as Account, { secret: Redacted.make(key), renew_at: null })).pipe(Effect.scoped, Effect.orDie, Effect.provide(layerComputer(mstackHome)))

export const signIn = Effect.fnUntraced(function*({ mstackHome }: World) {
  const files = yield* Files
  yield* files.write(join(mstackHome, "providers.yaml"), printYaml({ format: "2.0", providers: [provider] }))
  yield* files.write(join(mstackHome, "accounts.yaml"), printYaml(accounts))
  yield* Effect.forEach(Object.entries(keys), ([name, key]) => keepKey(mstackHome, name, key))
  return [provider as unknown as Provider]
})
