import { assert, describe, it } from "@effect/vitest"
import { Effect, Layer, Redacted } from "effect"
import { dirname, join } from "node:path"
import { makeModelServer, quotaEnded, say, badSignIn, serverFailed } from "../../../test/support/model-server/index.ts"
import type { Step } from "../../../test/support/model-server/index.ts"
import { layerAccounts, monthRow } from "../../core/accounts/index.ts"
import { Home, layerMachine } from "../../core/accounts/fixtures/computer.ts"
import type { Machine } from "../../core/accounts/fixtures/computer.ts"
import { providers as someProviders } from "../../core/records/fixtures/machine.ts"
import { parseCommand } from "../../core/program/arguments.ts"
import type { Caller } from "../../core/program/caller.ts"
import { parseYaml } from "../../core/schema/codec.ts"
import { Unavailable } from "../../core/schema/errors.ts"
import { AccountId } from "../../core/schema/ids.ts"
import type { AnyProgram } from "../../core/program/contract.ts"
import { accountAdd } from "../../core/program/contracts/account/add.ts"
import { findPlace } from "../../core/program/find-place.ts"
import { Place } from "../../core/program/place.ts"
import { Accounts, Credentials } from "../../core/services/accounts.ts"
import { Files } from "../../core/services/platform.ts"
import { MachineStore } from "../../core/services/store.ts"
import { documentOf } from "../../dsh/accounts/document.ts"
import { makeCodex, signedInAs } from "../../dsh/accounts/fixtures/codex.ts"
import { recordAt } from "../../dsh/accounts/fixtures/document.ts"
import { redirectFetch } from "../../dsh/accounts/fixtures/redirect.ts"
import { makeTokenServer, passDoor } from "../../dsh/accounts/fixtures/token-server.ts"
import { layerCredentials } from "../../dsh/accounts/store.ts"
import { Terminal } from "../../dsh/accounts/terminal.ts"
import { ownerText } from "../../owner-text/index.ts"
import { act, actOnce, controller, generalCto, read, refusal } from "../owner-side/fixtures/desk.ts"
import add from "./add.ts"
import check from "./check.ts"
import list from "./list.ts"
import pool from "./pool.ts"
import providers from "./providers.ts"
import signIn from "./sign-in.ts"

const owner: Caller = { _tag: "Owner", inputIsTerminal: true }
const none = { accounts: [], pools: {} }

interface Typed {
  /** In the order in which they are asked. */
  readonly answers?: ReadonlyArray<string>
  readonly key?: string
  readonly page?: (address: string) => Promise<void>
}

/** The owner of the test. What was asked and said is in `heard`. */
const layerOwner = ({ answers = [], key, page }: Typed, heard: Array<string>) => {
  const left = [...answers]
  const next = (question: string) =>
    Effect.suspend(() => {
      heard.push(question)
      const answer = left.shift()
      return answer === undefined ? Effect.fail(new Unavailable({ needs: "an answer", says: question })) : Effect.succeed(answer)
    })
  return Layer.succeed(Terminal, {
    say: (text) => Effect.sync(() => void heard.push(text)),
    ask: next,
    secret: (question) => Effect.sync(() => {
      heard.push(question)
      return key ?? ""
    }),
    openPage: (address) => Effect.promise(() => page?.(address) ?? Promise.resolve())
  })
}

const computer = (machine: Machine = {}) =>
  Layer.mergeAll(layerAccounts, ownerText("es")).pipe(
    Layer.provideMerge(layerCredentials),
    Layer.provideMerge(layerMachine({ accounts: none, providers: [], ...machine }))
  )

const by = (caller: Caller, typed: Typed = {}, heard: Array<string> = []) => ({
  once: (program: AnyProgram, given: object) => actOnce(program, "only", given, { caller }).pipe(Effect.provide(layerOwner(typed, heard))),
  refusal: (program: AnyProgram, given: object) => refusal(program, "only", given, { caller }).pipe(Effect.provide(layerOwner(typed, heard))),
  error: (program: AnyProgram, given: object) => Effect.flip(actOnce(program, "only", given, { caller })).pipe(Effect.provide(layerOwner(typed, heard)))
})

const fileOf = Effect.gen(function*() {
  const { mstackHome } = yield* Home
  return yield* Effect.fromResult(parseYaml(yield* (yield* Files).read(join(mstackHome, "accounts.yaml")))) as Effect.Effect<Record<string, any>>
})

/** The provider's page, that says the same mail each time. */
const page = Effect.fnUntraced(function*(mail: string | undefined) {
  yield* passDoor
  const server = yield* makeTokenServer(mail === undefined ? {} : { mail })
  yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ tokens: server.url })), (restore) => Effect.sync(restore))
  return server
})
const answering = Effect.fnUntraced(function*(step: Step) {
  const server = yield* makeModelServer({ sessions: [{ name: "try", match: () => true, turns: () => step }] })
  yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
})

/** A provider with a key and no consent. */
const thatAsksNothing = { ...someProviders.providers[1]!, id: "asks-nothing", consent: [] }

const plan = { provider: "chatgpt-plan", pool: "main" }
const keyed = { provider: "openai-key", pool: "spare", monthly_usd: 40 }

describe("account add, with a browser", () => {
  it.live("the owner signs in, and the pool is open for all the projects", () =>
    Effect.gen(function*() {
      const server = yield* page("bruno@example.com")
      const heard: Array<string> = []
      const added = yield* by(owner, { answers: ["sí"], page: server.browser }, heard).once(add, plan)
      assert.deepStrictEqual(added, { account: "plan-1", provider: "chatgpt-plan", pool: "main", projects: ["all"] })
      const file = yield* fileOf
      const [account] = file["accounts"]
      assert.strictEqual(account.identity, "b***@example.com")
      assert.hasAllKeys(account.consent, ["background-work", "keep-paid-credits-off"])
      assert.deepStrictEqual(file["pools"], { main: { account: "plan-1", projects: "all" } })
      assert.isTrue(yield* (yield* Credentials).isThere(account))
      // It asks one consent and gives the command for the account it saved
      assert.lengthOf(heard.filter((line) => line.includes("(sí/no)")), 1)
      assert.include(heard.at(-1), "mstack account sign-in chatgpt-plan plan-1")
      assert.isTrue(heard.some((line) => line.includes("100 %")))
      assert.notInclude(heard.join() + JSON.stringify([added, file]), "bruno")
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("each computer has one id, and it is the same the next time", () =>
    Effect.gen(function*() {
      const server = yield* page("bruno@example.com")
      const pages: Array<string> = []
      const typed = { answers: ["sí", ""], page: (address: string) => (pages.push(address), server.browser(address)) }
      yield* by(owner, typed).once(add, { provider: "chatgpt-plan" })
      const { mstackHome } = yield* Home
      const id = yield* (yield* Files).read(join(mstackHome, "device-id"))
      assert.match(id.trim(), /^[0-9a-f-]{36}$/)
      yield* by(owner, typed).refusal(add, { provider: "chatgpt-plan" })
      assert.strictEqual(yield* (yield* Files).read(join(mstackHome, "device-id")), id)
      assert.lengthOf(pages, 2)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("the same account twice is refused, and one whose sign-in is over is signed in again", () =>
    Effect.gen(function*() {
      const server = yield* page("bruno@example.com")
      const typed = { answers: ["sí", ""], page: server.browser }
      yield* by(owner, typed).once(add, plan)
      assert.strictEqual(yield* by(owner, typed).refusal(add, { provider: "chatgpt-plan" }), "same-identity")
      const [account] = (yield* fileOf)["accounts"]
      const credentials = yield* Credentials
      yield* credentials.remove(account)
      assert.strictEqual((yield* by(owner, typed).once(add, plan))["account"], "plan-1")
      assert.isTrue(yield* credentials.isThere(account))
      assert.lengthOf((yield* fileOf)["accounts"], 1)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("another person with the same first letter and the same domain has another account", () =>
    Effect.gen(function*() {
      const heard: Array<string> = []
      const signsIn = (mail: string) =>
        Effect.gen(function*() {
          const server = yield* page(mail)
          return yield* by(owner, { answers: ["sí", ""], page: server.browser }, heard).once(add, { provider: "chatgpt-plan" })
        }).pipe(Effect.scoped)
      assert.strictEqual((yield* signsIn("bruno@example.com"))["account"], "plan-1")
      const [first] = (yield* fileOf)["accounts"]
      // Also when the first one is signed out: this is not its new sign-in
      yield* (yield* Credentials).remove(first)
      assert.strictEqual((yield* signsIn("bianca@example.com"))["account"], "plan-2")
      const file = yield* fileOf
      const [one, two] = file["accounts"]
      assert.strictEqual(one.identity, two.identity)
      assert.notStrictEqual(one.identity_sha256, two.identity_sha256)
      assert.isFalse(yield* (yield* Credentials).isThere(one))
      assert.notMatch(heard.join() + JSON.stringify(file), /bruno|bianca/)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("a provider that does not say whose it is: the owner does", () =>
    Effect.gen(function*() {
      const server = yield* page(undefined)
      yield* by(owner, { answers: ["si", "carla@example.com"], page: server.browser }).once(add, plan)
      const [account] = (yield* fileOf)["accounts"]
      assert.strictEqual(account.identity, "c***@example.com")
      assert.isUndefined(account.quota_from)
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("what cannot be is refused before the page opens", () =>
    Effect.gen(function*() {
      const pages: Array<string> = []
      const here = { ...plan, projects: ["facturas"] }
      const typed = { answers: ["no"], page: (address: string) => Promise.resolve(void pages.push(address)) }
      assert.strictEqual(yield* by(owner, typed).refusal(add, here), "no-consent")
      assert.strictEqual(yield* by(controller).refusal(add, { ...here, words: "agrega mi plan" }), "no-consent")
      assert.strictEqual(yield* by(controller).refusal(add, plan), "not-the-owner")
      assert.include((yield* by(controller).error(add, plan)).message, "on standard input")
      assert.strictEqual(yield* by({ _tag: "Owner", inputIsTerminal: false }).refusal(add, plan), "not-the-owner")
      assert.strictEqual(yield* by(owner).refusal(add, { ...plan, projects: ["lejos"] }), "provider-not-there")
      for (const given of [{ provider: "nobody" }, { provider: "chatgpt-plan", projects: ["all"] }, { ...plan, projects: ["ninguno"] }, { ...plan, monthly_usd: 3 }]) {
        assert.strictEqual((yield* by(owner).error(add, given))._tag, "Misused")
      }
      assert.deepStrictEqual(pages, [])
      assert.deepStrictEqual((yield* fileOf)["accounts"], [])
    }).pipe(Effect.scoped, Effect.provide(computer({
      projects: [{ name: "facturas", path: "/facturas", host: null, controller: null }, { name: "lejos", path: "/lejos", host: "a-server", controller: null }]
    }))))

  it.live("a second account of a provider that allows one is not opened for a pool, and can be saved", () =>
    Effect.gen(function*() {
      const first = { id: "plan-1", provider: "chatgpt-plan", identity: "a***@example.com" }
      yield* Effect.gen(function*() {
        const server = yield* page("bruno@example.com")
        const typed = { answers: ["sí", ""], page: server.browser }
        assert.strictEqual(yield* by(owner, typed).refusal(add, { ...plan, pool: "other" }), "too-many-accounts")
        const saved = yield* by(owner, typed).once(add, { provider: "chatgpt-plan" })
        assert.deepStrictEqual(saved, { account: "plan-2", provider: "chatgpt-plan", pool: null, projects: [] })
      }).pipe(Effect.scoped, Effect.provide(computer({ accounts: { accounts: [first], pools: { main: { account: "plan-1", projects: "all" } } } })))
    }))
})

describe("account add, with a key", () => {
  it.live("the owner pastes it once, and only the store of credentials has it", () =>
    Effect.gen(function*() {
      const heard: Array<string> = []
      const added = yield* by(owner, { answers: ["sí", ""], key: " a-made-up-key \n" }, heard).once(add, keyed)
      assert.strictEqual(added["account"], "key-1")
      const { mstackHome } = yield* Home
      const files = yield* Files
      assert.deepStrictEqual(yield* recordAt(mstackHome, "key-1"), { kind: "api-key", key: "a-made-up-key" })
      assert.strictEqual((yield* files.info(documentOf(mstackHome)))!.mode & 0o777, 0o600)
      assert.isUndefined(yield* files.info(join(mstackHome, "keys")))
      const file = yield* fileOf
      assert.deepInclude(file["accounts"][0], { key: "file:key-1", monthly_usd: 40 })
      assert.notInclude(JSON.stringify([added, file, heard]), "a-made-up-key")
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("one is never given in a chat, whatever its provider asks", () =>
    Effect.gen(function*() {
      const no = yield* by(controller).error(add, { ...keyed, provider: "asks-nothing", words: "abre la clave con 40 al mes" })
      assert.strictEqual(no._tag, "Unavailable")
      assert.include(no.message, "never given in a chat")
      assert.deepStrictEqual((yield* fileOf)["accounts"], [])
    }).pipe(Effect.scoped, Effect.provide(computer({ providers: [thatAsksNothing] }))))

  it.live("with the name of one that is there, the new key takes its place, and the account stays", () =>
    Effect.gen(function*() {
      const { mstackHome } = yield* Home
      const giving = (name: string, key: string) => by(owner, { answers: ["sí", name], key })
      yield* giving("mine", "one").once(add, keyed)
      const again = yield* giving("mine", "two").once(add, { provider: "openai-key", monthly_usd: 30 })
      assert.strictEqual(again["account"], "key-1")
      assert.deepStrictEqual(yield* recordAt(mstackHome, "key-1"), { kind: "api-key", key: "two" })
      const file = yield* fileOf
      assert.lengthOf(file["accounts"], 1)
      assert.deepInclude(file["accounts"][0], { id: "key-1", key: "file:mine", monthly_usd: 30 })
      assert.deepStrictEqual(file["pools"], { spare: { account: "key-1", projects: "all" } })
      // Of another provider it is another account, and the name is taken
      assert.strictEqual(yield* giving("mine", "three").refusal(add, { provider: "deepseek-key", monthly_usd: 3 }), "same-identity")
      assert.deepStrictEqual(yield* recordAt(mstackHome, "key-1"), { kind: "api-key", key: "two" })
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("a consent that nobody asked the owner is not written, whatever the words of the chat are", () =>
    Effect.gen(function*() {
      for (const words of ["abre la clave", "x", "sí, la clave tiene un límite"]) {
        const no = yield* by(controller).error(add, { ...keyed, words })
        assert.include(no.message, "no-consent")
        assert.include(no.message, "monthly-cap")
      }
      assert.deepStrictEqual((yield* fileOf)["accounts"], [])
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("the command that a refusal gives opens the account as it is written, with the pool and the limit", () =>
    Effect.gen(function*() {
      const words = "abre la clave"
      const wanted = { ...keyed, projects: ["facturas", "otro"] }
      const noConsent = yield* by(controller).error(add, { ...wanted, words })
      const noKey = yield* by(controller).error(add, { ...wanted, provider: "asks-nothing", words })
      const inPlan = yield* by(controller).error(add, { ...plan, words })
      const commandIn = ({ message }: { readonly message: string }) => /`mstack account add ([^`]+)`/.exec(message)![1]!.split(" ")
      const read = (error: { readonly message: string }) => {
        const parsed = parseCommand(accountAdd, commandIn(error))
        return parsed._tag === "Run" ? parsed.given : parsed
      }
      assert.deepStrictEqual(read(noConsent), wanted)
      assert.deepStrictEqual(read(noKey), { ...wanted, provider: "asks-nothing" })
      assert.deepStrictEqual(read(inPlan), plan)
      assert.strictEqual((yield* by(owner, { answers: ["sí", ""], key: "made-up" }).once(add, read(noConsent)))["account"], "key-1")
    }).pipe(Effect.scoped, Effect.provide(computer({ providers: [thatAsksNothing] }))))

  it.live("one key is one account, also when several add it at once or it has two names", () =>
    Effect.gen(function*() {
      const adding = (name: string, monthly_usd: number) => Effect.result(by(owner, { answers: ["sí", name], key: "one" }).once(add, { provider: "openai-key", monthly_usd }))
      const all = yield* Effect.all([1, 2, 3].map((usd) => adding("mine", usd)), { concurrency: "unbounded" })
      assert.lengthOf(all.filter(({ _tag }) => _tag === "Success"), 1)
      for (const one of all) if (one._tag === "Failure") assert.include(one.failure.message, "same-identity")
      assert.lengthOf((yield* fileOf)["accounts"], 1)
      for (const name of ["mine", "a-copy"]) {
        assert.strictEqual(yield* by(owner, { answers: ["sí", name], key: "one" }).refusal(add, { provider: "openai-key", monthly_usd: 5 }), "same-identity")
      }
    }).pipe(Effect.scoped, Effect.provide(computer())))

  it.live("a key has a limit and valid name", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* by(owner).refusal(add, { provider: "openai-key" }), "no-monthly-cap")
      assert.strictEqual(yield* by(owner, { answers: ["no"] }).refusal(add, keyed), "no-consent")
      assert.strictEqual((yield* by(owner, { answers: ["sí", ""], key: "" }).error(add, keyed))._tag, "Misused")
      assert.strictEqual((yield* by(owner, { answers: ["sí", "Not A Name"] }).error(add, keyed))._tag, "Misused")
      assert.deepStrictEqual((yield* fileOf)["accounts"], [])
      assert.isUndefined(yield* recordAt((yield* Home).mstackHome, "key-1"))
    }).pipe(Effect.scoped, Effect.provide(computer())))
})

const two = {
  accounts: [
    { id: "plan-1", provider: "chatgpt-plan", identity: "a***@example.com" },
    { id: "plan-2", provider: "chatgpt-plan", identity: "b***@example.com" },
    { id: "key-1", provider: "openai-key", key: "file:key-1", monthly_usd: 5 }
  ],
  pools: { main: { account: "plan-1", projects: ["facturas"] }, other: { account: "plan-2", projects: [] }, spare: { account: "key-1", projects: ["otro"] } }
}

const outside = (project?: string) => Effect.flatMap(Home, ({ mstackHome }) => {
  const folder = dirname(mstackHome)
  return findPlace({ folder, project, env: { HOME: folder } })
})

describe("account sign-in", () => {
  const given = { provider: "chatgpt-plan", account: "plan-1" }
  const folder = Effect.map(Home, ({ mstackHome }) => join(mstackHome, "credentials", "codex", "plan-1"))
  const windows = { secondary: { used: 37, resets: "2099-12-27T10:00:00.000Z" } }

  it.live("only the owner at a terminal can sign in to the folder of a plan", () =>
    Effect.gen(function*() {
      yield* makeCodex({})
      const callers: ReadonlyArray<Caller> = [generalCto, controller, { _tag: "Supervisor" }, { _tag: "Service" }, { _tag: "Owner", inputIsTerminal: false }]
      for (const caller of callers) assert.strictEqual(yield* by(caller).refusal(signIn, given), "not-the-owner")
      assert.strictEqual(yield* by(owner).refusal(signIn, { ...given, provider: "openai-key" }), "other-provider")
      assert.strictEqual(yield* by(owner).refusal(signIn, { ...given, account: "missing" }), "no-such-account")
      assert.strictEqual((yield* by(owner).error(signIn, { provider: "openai-key", account: "key-1" }))._tag, "Misused")
      assert.isUndefined(yield* (yield* Files).info(dirname(yield* folder)))
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))

  it.live("the owner signs in once outside a project and sees the windows of that private folder", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs("ana@example.com", windows))
      const home = yield* folder
      const files = yield* Files
      assert.isUndefined(yield* files.info(home))
      const text = yield* read(signIn, "only", given, { caller: owner })
      assert.include(text, "Semana: 37 % usado")
      assert.notInclude(text, "@")
      assert.strictEqual((yield* files.info(home))!.mode, 0o700)
      assert.deepStrictEqual((yield* codex.askedIn(home)).map(({ args, method }) => args ?? method),
        [["login"], ["app-server"], "initialize", "initialized", "account/read", "account/rateLimits/read"])
      const kept = (yield* (yield* Accounts).now(AccountId.make("plan-1"))).windows
      assert.deepInclude(kept.find(({ window }) => window === "week"), { used_percent: 37, error: null })
      assert.isUndefined((yield* fileOf)["accounts"][0].quota_from)
    }).pipe(Effect.provideServiceEffect(Place, outside()), Effect.scoped, Effect.provide(computer({ accounts: two }))))

  it.live("an account that names a folder signs in there and keeps quota_from", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs("ana@example.com", windows))
      const account = { ...two.accounts[0]!, quota_from: codex.folder }
      yield* Effect.gen(function*() {
        yield* by(owner).once(signIn, given)
        assert.deepStrictEqual((yield* codex.asked).slice(0, 2).map(({ args }) => args), [["login"], ["app-server"]])
        assert.strictEqual((yield* fileOf)["accounts"][0].quota_from, codex.folder)
        assert.isUndefined(yield* (yield* Files).info(yield* folder))
      }).pipe(Effect.provide(computer({ accounts: { accounts: [account], pools: {} } })))
    }).pipe(Effect.scoped, Effect.provide(layerMachine())))

  it.live("another account is refused in Spanish without showing its mail or asking for its windows", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex(signedInAs("berta@example.com", windows))
      const error = yield* by(owner).error(signIn, given)
      assert.include(error.message, "otra cuenta, distinta de «plan-1»")
      assert.include(error.message, "No se mostrará nada")
      assert.notMatch(error.message + JSON.stringify(error), /@|berta|37 %/)
      assert.notInclude((yield* codex.askedIn(yield* folder)).map(({ method }) => method), "account/rateLimits/read")
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))

  it.live("when codex is missing the owner learns what to put on PATH", () =>
    Effect.gen(function*() {
      const codex = yield* makeCodex({})
      // The fixture restores PATH when the scope closes
      process.env["PATH"] = codex.folder
      const error = yield* by(owner).error(signIn, given)
      assert.strictEqual(error._tag, "Unavailable")
      assert.include(error.message, "Instala Codex CLI y agrega codex al PATH")
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))
})

describe("account pool", () => {
  it.live("the owner says which projects use it, inside what its provider allows", () =>
    Effect.gen(function*() {
      assert.deepStrictEqual(yield* by(owner).once(pool, { name: "spare", projects: ["all"] }), { pool: "spare", projects: ["all"] })
      yield* by(controller).once(pool, { name: "main", projects: ["facturas", "otro"], words: "que los dos usen el plan" })
      assert.deepStrictEqual((yield* fileOf)["pools"]["main"], { account: "plan-1", projects: ["facturas", "otro"] })
      assert.strictEqual(yield* by(owner).refusal(pool, { name: "other", projects: ["otro"] }), "too-many-accounts")
      assert.strictEqual(yield* by(controller).refusal(pool, { name: "main", projects: ["all"] }), "not-the-owner")
      assert.strictEqual((yield* by(owner).error(pool, { name: "nothing", projects: ["all"] }))._tag, "Misused")
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))

  it.live("a project on a server cannot use a provider that runs only here", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* by(owner).refusal(pool, { name: "main", projects: ["otro"] }), "provider-not-there")
    }).pipe(Effect.scoped, Effect.provide(computer({
      accounts: two,
      projects: [{ name: "facturas", path: "/facturas", host: null, controller: null }, { name: "otro", path: "/otro", host: "a-server", controller: null }]
    }))))
})

describe("before init", () => {
  it.live("account list shows only pools open to all projects, with their accounts and models", () =>
    Effect.gen(function*() {
      for (const caller of [owner, controller]) {
        const rows = yield* act(list, "only", {}, { caller })
        assert.lengthOf(rows, 1)
        assert.deepInclude(rows[0], { pool: "main", account: "plan-1", provider: "chatgpt-plan", monthly_usd: null })
        assert.isAbove(rows[0]!["models"].length, 1)
      }
    }).pipe(Effect.provideServiceEffect(Place, outside()), Effect.scoped, Effect.provide(computer({
      accounts: {
        accounts: two.accounts,
        pools: { main: { account: "plan-1", projects: "all" }, spare: two.pools.spare },
        by_pool: { facturas: { main: "plan-2" } }
      }
    }))))

  it.live("account providers shows every provider to the owner and controller without a project", () =>
    Effect.gen(function*() {
      const all = yield* (yield* Accounts).providers
      assert.isNotEmpty(all)
      for (const caller of [owner, controller]) {
        const rows = yield* act(providers, "only", {}, { caller })
        assert.deepStrictEqual(rows.map(({ provider }) => provider), all.map(({ id }) => id))
      }
    }).pipe(Effect.provideServiceEffect(Place, outside()), Effect.scoped, Effect.provide(computer())))

  it.live("account list and account providers still refuse an unknown --project", () =>
    Effect.gen(function*() {
      for (const program of [list, providers]) {
        const error = yield* Effect.flip(act(program, "only", {}, { caller: owner }))
        assert.strictEqual(error._tag, "Misused")
        assert.include(error.message, "no project `missing`")
      }
    }).pipe(Effect.provideServiceEffect(Place, outside("missing")), Effect.scoped, Effect.provide(computer())))
})

describe("account list", () => {
  it("lists the chosen account once in its pool even when it was saved without a pool", () =>
    Effect.gen(function*() {
      for (const caller of [generalCto, owner]) {
        const rows = yield* act(list, "only", {}, { caller })
        assert.deepStrictEqual(rows.map(({ pool, account }) => [pool, account]), [["main", "plan-2"]])
      }
    }).pipe(Effect.scoped, Effect.provide(computer({
      accounts: { accounts: two.accounts.slice(0, 2), pools: { main: two.pools.main }, by_pool: { facturas: { main: "plan-2" } } }
    }))))

  it.live("a role sees the pools of its project, and the owner also what is saved", () =>
    Effect.gen(function*() {
      const rows = yield* act(list, "only", {}, { caller: generalCto })
      assert.deepStrictEqual(rows.map(({ account, monthly_usd, pool: its }) => [its, account, monthly_usd]), [["main", "plan-1", null]])
      assert.isAbove(rows[0]!["models"].length, 1)
      const text = yield* read(list, "only", {}, { caller: owner })
      assert.include(text, "main: plan-1 of chatgpt-plan")
      assert.include(text, "(no pool): key-2 of deepseek-key, up to USD 3 a month")
    }).pipe(Effect.scoped, Effect.provide(computer({
      accounts: { ...two, accounts: [...two.accounts, { id: "key-2", provider: "deepseek-key", key: "file:key-2", monthly_usd: 3 }] }
    }))))
})

describe("account check", () => {
  const tried = (step: Step) =>
    Effect.gen(function*() {
      yield* answering(step)
      yield* (yield* Credentials).keep(two.accounts[2] as never, { secret: Redacted.make("a-made-up-key"), renew_at: null })
      return yield* Effect.result(actOnce(check, "only", { account: "key-1" }, { caller: owner }))
    })
  const stateOf = Effect.flatMap(MachineStore, (machine) => machine.row("account_state", { account: "key-1" as never }))

  it.live("what it answered is known by every project", () =>
    Effect.gen(function*() {
      const spent = yield* tried(quotaEnded())
      assert.deepInclude(spent, { _tag: "Failure" })
      assert.strictEqual((yield* stateOf)?.state, "spent")
      const open = yield* tried(say("ready"))
      assert.deepNestedInclude(open, { "success.state": "open", "success.until": null })
      assert.strictEqual((yield* stateOf)?.state, "open")
      const unknown = yield* tried(serverFailed())
      assert.deepNestedInclude(unknown, { "success.state": "unknown" })
      assert.strictEqual((yield* stateOf)?.state, "open")
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))

  it.live("each one is counted, and account-spent: with a month that is over no request goes out", () =>
    Effect.gen(function*() {
      const server = yield* makeModelServer({ sessions: [{ name: "try", match: () => true, turns: () => say("ready", { usage: { input: 1000, cached: 0, written: 0, output: 50_000_000 } }) }] })
      yield* Effect.acquireRelease(Effect.sync(() => redirectFetch({ models: server.url })), (restore) => Effect.sync(restore))
      yield* (yield* Credentials).keep(two.accounts[2] as never, { secret: Redacted.make("a-made-up-key"), renew_at: null })
      yield* actOnce(check, "only", { account: "key-1" }, { caller: owner })
      const month = yield* (yield* MachineStore).row("account_window", monthRow("key-1" as never))
      assert.isAbove(month!.amount!, 5)
      assert.strictEqual((yield* stateOf)?.state, "spent")
      const no = yield* Effect.flip(actOnce(check, "only", { account: "key-1" }, { caller: owner }))
      assert.deepInclude(no, { _tag: "Refused", rule: "account-spent" })
      assert.include(no.message, "of the 5 of its month")
      assert.include(no.message, "mstack account limit key-1 <usd>")
      assert.lengthOf(server.requests, 1)
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))

  it.live("spent, signed out and unknown accounts are refused by their name", () =>
    Effect.gen(function*() {
      const rule = (step: Step) => Effect.map(tried(step), (one) => one._tag === "Failure" && "rule" in one.failure ? one.failure.rule : one)
      assert.strictEqual(yield* rule(quotaEnded()), "account-spent")
      assert.strictEqual(yield* rule(badSignIn()), "not-signed-in")
      assert.strictEqual(yield* refusal(check, "only", { account: "plan-1" }, { caller: owner }), "not-signed-in")
      assert.strictEqual(yield* refusal(check, "only", { account: "nobody" }, { caller: owner }), "no-such-account")
    }).pipe(Effect.scoped, Effect.provide(computer({ accounts: two }))))
})
