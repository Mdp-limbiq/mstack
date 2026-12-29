import { assert, describe, it } from "@effect/vitest"
import { Effect, Result } from "effect"
import { accounts, providers } from "../records/fixtures/machine.ts"
import { Refused } from "../schema/errors.ts"
import { AccountId, Day, PoolId, ProjectName, ProviderId } from "../schema/ids.ts"
import { takeTheirs } from "../records/new-project/accounts.ts"
import { accountOf, tooMany } from "../records/opened.ts"
import type { Opened } from "../records/machine-files.ts"
import type { Account, Accounts, Provider } from "../schema/machine/index.ts"
import { cutIdentity, identityOf } from "./identity.ts"
import { freeId, readProjects, twinOf, withAccount, withProjects } from "./open.ts"

const opened = (more: Partial<Accounts> = {}, host: string | null = null): Opened => ({
  accounts: { ...accounts as unknown as Accounts, ...more },
  projects: {
    format: "2.0",
    projects: [
      { name: ProjectName.make("facturas"), path: "/facturas", host: null, controller: null },
      { name: ProjectName.make("otro"), path: "/otro", host, controller: null }
    ]
  } as unknown as Opened["projects"],
  providers: providers.providers as unknown as ReadonlyArray<Provider>
})
const [plan, keys] = opened().providers as [Provider, Provider]
const planAccount = (id: string, identity: string) => ({ id: AccountId.make(id), provider: plan.id, identity }) as Account
const pool = PoolId.make("nuevo")

const ruleOf = <A>(effect: Effect.Effect<A, { readonly message: string }>) =>
  Effect.map(Effect.result(effect), (it) => Result.isFailure(it) && it.failure instanceof Refused ? it.failure.rule : it)

describe("opening an account", () => {
  it("init keeps its own pool account when the owner lifted the provider limit", () => {
    const name = ProjectName.make("facturas")
    const first = AccountId.make("plan-1")
    const second = AccountId.make("plan-2")
    const before = opened({ used: { [name]: { [plan.id]: second }, [ProjectName.make("otro")]: { [plan.id]: second } } })
    assert.deepStrictEqual(Result.getOrThrow(takeTheirs(before, "nuevo")), [{ provider: plan.id, account: second, instead: first }])
    const lifted = opened({ ...before.accounts, several: { [plan.id]: { words: "Usa ambas", day: Day.make("2026-12-28") } } })
    assert.deepStrictEqual(Result.getOrThrow(takeTheirs(lifted, "nuevo")), [])
    assert.isEmpty(tooMany(lifted, plan, [name, "nuevo"]))
    assert.strictEqual(accountOf(lifted, "nuevo", "main")?.id, first)
    assert.strictEqual(accountOf(lifted, name, "main")?.id, second)
  })

  it.effect("the same account twice is refused", () =>
    Effect.gen(function*() {
      const rule = yield* ruleOf(withAccount(opened(), { account: planAccount("plan-3", "b***@example.com"), provider: plan, pool: undefined, projects: "all" }))
      assert.strictEqual(rule, "same-identity")
    }))

  it.effect("two addresses that look the same when they are cut are two accounts", () =>
    Effect.gen(function*() {
      const add = (id: string, mail: string, file: Partial<Accounts> = {}) =>
        withAccount(opened(file), { account: { ...planAccount(id, ""), ...identityOf(mail) }, provider: plan, pool: undefined, projects: "all" })
      const file = yield* add("plan-3", "dora@example.com")
      assert.strictEqual(identityOf("dora@example.com").identity, identityOf("diego@example.com").identity)
      assert.lengthOf((yield* add("plan-4", "diego@example.com", file)).accounts, 7)
      assert.strictEqual(yield* ruleOf(add("plan-4", " Dora@Example.com", file)), "same-identity")
      assert.strictEqual(twinOf(opened(file), { provider: plan.id, ...identityOf("dora@example.com") })?.id, "plan-3")
      assert.isUndefined(twinOf(opened(file), { provider: plan.id, ...identityOf("diego@example.com") }))
      // One that was written with no more than the cut one
      assert.strictEqual(yield* ruleOf(add("plan-4", "bruno@example.com")), "same-identity")
    }))

  it.effect("the same key twice is refused", () =>
    Effect.gen(function*() {
      const account = { id: AccountId.make("key-3"), provider: keys.id, key: "file:key-1", monthly_usd: 3 } as Account
      assert.strictEqual(yield* ruleOf(withAccount(opened(), { account, provider: keys, pool: undefined, projects: "all" })), "same-identity")
    }))

  it.effect("a second one of a provider that allows one at once is refused as soon as a pool uses it", () =>
    Effect.gen(function*() {
      const given = { account: planAccount("plan-3", "d***@example.com"), provider: plan, projects: "all" as const }
      assert.strictEqual(yield* ruleOf(withAccount(opened(), { ...given, pool })), "too-many-accounts")
      assert.lengthOf((yield* withAccount(opened(), { ...given, pool: undefined })).accounts, 6)
    }))

  it.effect("a project on a server cannot use a provider that runs only here", () =>
    Effect.gen(function*() {
      const account = { id: AccountId.make("key-3"), provider: keys.id } as Account
      const given = { account, provider: keys, pool }
      assert.strictEqual(yield* ruleOf(withAccount(opened({}, "a-server"), { ...given, projects: "all" })), "provider-not-there")
      const file = yield* withAccount(opened({}, "a-server"), { ...given, projects: [ProjectName.make("facturas")] })
      assert.deepStrictEqual(file.pools[pool], { account: account.id, projects: [ProjectName.make("facturas")] })
    }))

  it.effect("the projects of a pool are held to the same", () =>
    Effect.gen(function*() {
      const spare = PoolId.make("spare")
      assert.strictEqual(yield* ruleOf(withProjects(opened({}, "a-server"), spare, "all")), "provider-not-there")
      assert.strictEqual((yield* withProjects(opened(), spare, "all")).pools[spare]?.projects, "all")
      const two = opened({ pools: { ...opened().accounts.pools, [spare]: { account: AccountId.make("plan-2"), projects: [] } } })
      assert.strictEqual(yield* ruleOf(withProjects(two, spare, "all")), "too-many-accounts")
      assert.include((yield* Effect.flip(withProjects(opened(), PoolId.make("nadie"), "all"))).message, "there is no pool nadie")
    }))

  it.effect("only the projects of the computer can be named", () =>
    Effect.gen(function*() {
      assert.strictEqual(yield* readProjects(opened(), ["all"]), "all")
      assert.deepStrictEqual(yield* readProjects(opened(), ["otro"]), [ProjectName.make("otro")])
      assert.include((yield* Effect.flip(readProjects(opened(), ["otro", "mio"]))).message, "mio is not a project")
    }))

  it("the next name is the first that is free", () => {
    assert.strictEqual(freeId(opened(), plan), "plan-3")
    assert.strictEqual(freeId(opened({ accounts: [] }), { ...keys, id: ProviderId.make("keys") }), "key-1")
  })

  it("an address of mail is cut", () => {
    assert.strictEqual(cutIdentity("  bruno@example.com\n"), "b***@example.com")
  })
})
