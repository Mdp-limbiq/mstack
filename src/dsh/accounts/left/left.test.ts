import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { join } from "node:path"
import { identityOf } from "../../../core/accounts/index.ts"
import { Home, layerMachine } from "../../../core/accounts/fixtures/computer.ts"
import type { Account, Provider } from "../../../core/schema/machine/index.ts"
import { Credentials } from "../../../core/services/accounts.ts"
import { Files } from "../../../core/services/platform.ts"
import { balanceIs } from "../fixtures/balance.ts"
import { makeCodex, signedInAs } from "../fixtures/codex.ts"
import spanish from "../../../owner-text/es/accounts.ts"
import { layerCredentials } from "../store.ts"
import readCodex, { windowName } from "./codex-app-server.ts"
import readBalance from "./deepseek-balance.ts"

const mail = "bruno@example.com"
const key = "a-made-up-key"
const computer = layerCredentials.pipe(Layer.provideMerge(layerMachine()))
const plan = { left: { source: "codex-app-server", needs: "Codex signed in" }, sign_in: "browser" } as unknown as Provider
const its = (quota_from?: string) => ({ id: "plan-1", provider: "plan", ...identityOf(mail), ...(quota_from === undefined ? {} : { quota_from }) }) as Account
const reset = { short: "2026-12-23T14:00:00.000Z", week: "2026-12-27T10:00:00.000Z" }
const both = { primary: { used: 100, resets: reset.short }, secondary: { used: 62, resets: reset.week } }
const nothing = { minutes: null, used_percent: null, amount: null, currency: null, resets_at: null }

/** What the owner reads of an error has a reason in their language, and nothing of the English one. */
const isInSpanish = (error: string) => {
  const { text } = spanish.limitNotRead({ account: "plan-1", request: "Fechas", why: error })
  assert.match(text, / Por qué: (el programa que lo lee|falta decir) [^`]+\.$/, error)
  assert.notInclude(text, error)
}

describe("the plan, asked to the owner's Codex", () => {
  it.live("gives each window with its percent and its reset, and starts no turn", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs(mail, both))
      assert.deepStrictEqual(yield* readCodex(its(codex.folder), plan), [
        { ...nothing, window: "5 h", minutes: 300, used_percent: 100, resets_at: reset.short as never },
        { ...nothing, window: "week", minutes: 10_080, used_percent: 62, resets_at: reset.week as never },
        { ...nothing, window: "saved resets", amount: 1 }
      ])
      const [start, ...asked] = yield* codex.asked
      assert.deepStrictEqual(start?.args, ["app-server"])
      assert.deepStrictEqual(asked.map(({ method }) => method), ["initialize", "initialized", "account/read", "account/rateLimits/read"])
      // Nothing of who started it: a key in the environment would be another account
      assert.isEmpty(start!.env!.filter((name) => !["PATH", "HOME", "CODEX_HOME", "__CF_USER_TEXT_ENCODING"].includes(name)))
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("with another account it asks for no limit and shows nothing, and no mail is said", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs("berta@example.com", both))
      const error = yield* Effect.flip(readCodex(its(codex.folder), plan))
      assert.include(error.message, "an account that is not plan-1")
      assert.notMatch(JSON.stringify(error), /@/)
      assert.notInclude((yield* codex.asked).map(({ method }) => method), "account/rateLimits/read")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("each way to fail is said, with nothing of what it answered", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex({})
      const fails = (what: object) =>
        Effect.andThen(codex.says(what), Effect.map(Effect.flip(readCodex(its(codex.folder), plan)), ({ message }) => {
          isInSpanish(message)
          return message
        }))
      const good = signedInAs(mail, both)
      assert.include(yield* fails({ ...good, ends: "account/read" }), "it ended before it answered to `account/read`")
      const secret = { message: `${mail} has the token tok-123` }
      const said = yield* fails({ ...good, "account/rateLimits/read": { error: secret } })
      assert.include(said, "it answered with an error to `account/rateLimits/read`")
      assert.notMatch(said, /@|tok-/)
      const changed = yield* fails({ ...good, "account/rateLimits/read": { result: { limits: secret } } })
      assert.include(changed, "is not the one of the version that was read")
      assert.notMatch(changed, /@|tok-/)
      assert.include(yield* fails(signedInAs(null, both)), "it does not say who signed in")
      assert.include(yield* fails({ ...good, "account/read": { result: { account: null, requiresOpenaiAuth: true } } }), "it is not signed in to a plan")
      assert.include(yield* fails({ ...good, "account/read": { result: { account: { type: "apiKey" }, requiresOpenaiAuth: true } } }), "it is not signed in to a plan")
      assert.include(yield* fails(signedInAs("berta@example.com", both)), "an account that is not plan-1")
      assert.include(yield* fails(signedInAs(mail)), "it gave no window")
    }).pipe(Effect.scoped, Effect.provide(computer)), 30_000)

  it.live("the account has its own folder unless it names another in quota_from", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs(mail, { secondary: both.secondary }))
      const folder = join((yield* Home).mstackHome, "credentials", "codex", "plan-1")
      yield* (yield* Files).makeFolder(folder, 0o700)
      yield* codex.says(signedInAs(mail, { primary: both.primary }), folder)
      assert.strictEqual((yield* readCodex(its(), plan))[0]!.window, "5 h")
      assert.strictEqual((yield* readCodex(its(codex.folder), plan))[0]!.window, "week")
      yield* codex.says({ ...signedInAs(mail), "account/read": { result: { account: null } } }, folder)
      const error = yield* Effect.flip(readCodex(its(), plan))
      assert.include(error.message, "mstack account sign-in plan plan-1")
      assert.strictEqual((yield* codex.askedIn(folder)).at(-1)?.method, "account/read")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.effect("with no folder nothing is started", () =>
    Effect.gen(function*() {
      const { message } = yield* Effect.flip(readCodex(its(), plan))
      assert.include(message, "mstack account sign-in plan plan-1")
      assert.isUndefined(yield* (yield* Files).info(join((yield* Home).mstackHome, "credentials", "codex", "plan-1")))
      isInSpanish(message)
    }).pipe(Effect.provide(computer)))

  it.live("with no such program here it says so", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex({})
      // Only a folder with nothing: this computer may have a real one
      yield* Effect.acquireRelease(Effect.sync(() => {
        const before = process.env["PATH"]
        process.env["PATH"] = codex.folder
        return before
      }), (before) => Effect.sync(() => void (process.env["PATH"] = before)))
      const { message } = yield* Effect.flip(readCodex(its(codex.folder), plan))
      assert.include(message, "put codex on PATH")
      isInSpanish(message)
      assert.include(spanish.limitNotRead({ account: "plan-1", request: "Fechas", why: message }).text, "no está en este computador")
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it("a window has the name of its length", () => {
    const names = [300, 10_080, 43_200, 45, null].map((minutes) => windowName(minutes, "first window"))
    assert.deepStrictEqual(names, ["5 h", "week", "30 d", "45 min", "first window"])
  })
})

describe("the balance of a key", () => {
  const account = { id: "key-1", provider: "keys", key: "file:a-key", monthly_usd: 40 } as Account
  const provider = { sign_in: "key" } as Provider
  const withKey = Effect.flatMap(Credentials, (all) => all.keep(account, { secret: Redacted.make(key), renew_at: null }))

  it.live("is asked with the same key, and each currency is a window", () =>
    Effect.gen(function*() {
      yield* withKey
      const asked = yield* balanceIs(200, {
        is_available: true,
        balance_infos: [
          { currency: "USD", total_balance: "18.40", granted_balance: "0.00", topped_up_balance: "18.40" },
          { currency: "CNY", total_balance: "7.00", granted_balance: "7.00", topped_up_balance: "0.00" }
        ]
      })
      assert.deepStrictEqual(yield* readBalance(account, provider), [
        { ...nothing, window: "balance", amount: 18.4, currency: "USD" },
        { ...nothing, window: "balance CNY", amount: 7, currency: "CNY" }
      ])
      assert.deepStrictEqual(asked, [`GET /user/balance Bearer ${key}`])
    }).pipe(Effect.scoped, Effect.provide(computer)))

  it.live("what fails is said with no key", () =>
    Effect.gen(function*() {
      const { message: none } = yield* Effect.flip(readBalance(account, provider))
      assert.include(none, "has no key here")
      yield* withKey
      const fails = (status: number, body: unknown) =>
        Effect.scoped(Effect.andThen(balanceIs(status, body), Effect.map(Effect.flip(readBalance(account, provider)), ({ message }) => message)))
      const said = [
        yield* fails(401, { error: { message: `the key ${key} is not valid` } }),
        yield* fails(500, "down"),
        yield* fails(200, { balance: key }),
        yield* fails(200, { is_available: false, balance_infos: [] })
      ]
      assert.include(said[0], "does not take the key")
      assert.include(said[1], "answered with 500")
      assert.include(said[2], "is not the one that was read")
      assert.include(said[3], "gave no amount")
      assert.notInclude(said.join(), key)
    }).pipe(Effect.scoped, Effect.provide(computer)))
})
