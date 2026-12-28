import { Effect, Redacted } from "effect"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { readOpened } from "../../src/core/records/machine-files.ts"
import { printYaml } from "../../src/core/schema/codec.ts"
import { Time } from "../../src/core/schema/ids.ts"
import type { Account } from "../../src/core/schema/machine/index.ts"
import { Credentials } from "../../src/core/services/accounts.ts"
import { Files } from "../../src/core/services/platform.ts"
import { redirectFetch } from "../../src/dsh/accounts/fixtures/redirect.ts"
import { inTurn } from "../../src/dsh/accounts/fixtures/token-server.ts"
import type { TokenServer } from "../../src/dsh/accounts/fixtures/token-server.ts"
import { signIn } from "../../src/dsh/accounts/pi.ts"
import { layerComputer } from "./computer.ts"

// The one computer of a test, with a plan that a made-up server gave.

export const account = { id: "plan-1", provider: "chatgpt-plan", identity: "a***@example.com" } as Account
/** For `--import`: a dsh that asks the servers of the test. */
export const redirect = pathToFileURL(join(import.meta.dirname, "../../src/dsh/accounts/fixtures/redirect.ts")).href

const writeAccounts = (mstackHome: string) =>
  Effect.flatMap(Files, (files) =>
    files.write(join(mstackHome, "accounts.yaml"), printYaml({ format: "2.0", accounts: [account], pools: { main: { account: account.id, projects: "all" } } })))

/**
 * With a sign-in that lasts longer than any test. Nobody signs in, so a long test does not keep the port of the sign-ins
 * from the others.
 */
export const alreadySignedInto = (mstackHome: string) =>
  Effect.gen(function*() {
    yield* writeAccounts(mstackHome)
    const expires = Date.now() + 10 * 86_400_000
    yield* (yield* Credentials).keep(account, {
      secret: Redacted.make(JSON.stringify({ access: "access-1", refresh: "refresh-1", expires })),
      renew_at: Time.make(new Date(expires).toISOString())
    })
  }).pipe(Effect.orDie, Effect.provide(layerComputer(mstackHome)))

/** `~/.mstack` of the one computer, with a sign-in that has to be renewed before it is used. */
export const signedInto = (mstackHome: string, tokens: TokenServer) =>
  Effect.gen(function*() {
    yield* writeAccounts(mstackHome)
    const { providers } = yield* readOpened
    yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ tokens: tokens.url })), (restore) => Effect.sync(restore))
    const given = yield* inTurn(signIn(providers.find(({ id }) => id === account.provider)!, "8b0f3a52-3f0a-4a83-9f44-0d6f0a4b1c11", {
      notify: (event) => event.type === "auth_url" ? void tokens.browser(event.url) : undefined,
      prompt: () => new Promise(() => {})
    }))
    yield* (yield* Credentials).keep(account, { ...given, renew_at: Time.make("2020-01-01T00:00:00.000Z") })
    return providers
  }).pipe(Effect.scoped, Effect.orDie, Effect.provide(layerComputer(mstackHome)))
