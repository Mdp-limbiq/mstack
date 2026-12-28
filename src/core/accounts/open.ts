import { Effect } from "effect"
import type { Opened } from "../records/machine-files.ts"
import { isSameIdentity, sameIdentity, tooMany } from "../records/opened.ts"
import { Misused, Refused } from "../schema/errors.ts"
import { AccountId, ProjectName } from "../schema/ids.ts"
import type { PoolId, ProviderId } from "../schema/ids.ts"
import type { Account, Accounts, Provider } from "../schema/machine/index.ts"

// What the owner may open: which account of a provider, in which pool and for which projects.

type Projects = "all" | ReadonlyArray<ProjectName>

export const providerNamed = ({ providers }: Opened, id: ProviderId): Effect.Effect<Provider, Misused> => {
  const found = providers.find((one) => one.id === id)
  return found === undefined
    ? Effect.fail(new Misused({ says: `providers.yaml has no ${id}. It has ${providers.map((one) => one.id).join(", ")}` }))
    : Effect.succeed(found)
}

/** `all`, or names that are in `projects.yaml`. */
export const readProjects = Effect.fnUntraced(function*({ projects: { projects } }: Opened, given: ReadonlyArray<string>) {
  if (given.length === 1 && given[0] === "all") return "all" as const
  const unknown = given.filter((name) => !projects.some((one) => one.name === name))
  if (given.length === 0 || unknown.length > 0) {
    return yield* new Misused({ says: `${unknown.join(", ") || "nothing"} is not a project of this computer. Say \`all\`, or some of ${projects.map(({ name }) => name).join(", ")}` })
  }
  return given.map((name) => ProjectName.make(name))
})

const namesOf = ({ projects: { projects } }: Opened, given: Projects) => given === "all" ? projects.map(({ name }) => name) : given

/** A provider may forbid a computer that is rented, and then a project that runs on one cannot use it. */
export const notThere = ({ projects: { projects } }: Opened, provider: Provider, given: ReadonlyArray<ProjectName>) => {
  const out = projects.filter(({ host, name }) => given.includes(name) && !provider.runs_on.includes(host === null ? "local" : "server"))
  return out.length === 0 ? [] : [
    new Refused({
      rule: "provider-not-there",
      says: `${provider.id} runs only on ${provider.runs_on.join(" and ")}, and ${out.map(({ name, host }) => `${name} is on ${host ?? "this computer"}`).join(", ")}`,
      satisfy: "Name with `--projects` only the ones that are where it runs"
    })
  ]
}

export const everyProject = ({ projects: { projects } }: Opened) => projects.map(({ name }) => name)

/** The first of `plan-1`, `plan-2`… or `key-1`, `key-2`… that nobody has. */
export const freeId = ({ accounts: { accounts } }: Opened, provider: Provider): AccountId => {
  const word = provider.sign_in === "browser" ? "plan" : "key"
  let number = 1
  while (accounts.some(({ id }) => id === `${word}-${number}`)) number += 1
  return AccountId.make(`${word}-${number}`)
}

/** The pool with its projects, and what it would break. */
const withPool = Effect.fnUntraced(function*(opened: Opened, provider: Provider, account: AccountId, pool: PoolId, projects: Projects) {
  const accounts: Accounts = { ...opened.accounts, pools: { ...opened.accounts.pools, [pool]: { account, projects } } }
  const next = { ...opened, accounts }
  // It counts the projects that nobody registered yet as one, because `all` is of them too
  const [no] = [
    ...notThere(opened, provider, namesOf(opened, projects)),
    ...tooMany(next, provider, [...everyProject(opened), ...(projects === "all" ? ["a-new-project"] : [])])
  ]
  return no === undefined ? accounts : yield* no
})

export interface NewAccount {
  readonly account: Account
  readonly provider: Provider
  readonly pool: PoolId | undefined
  readonly projects: Projects
}

/** A pool that is new, or that this account has already. */
const openPool = Effect.fnUntraced(function*(opened: Opened, provider: Provider, account: AccountId, pool: PoolId, projects: Projects) {
  const taken = opened.accounts.pools[pool]
  if (taken !== undefined && taken.account !== account) {
    return yield* new Misused({ says: `the pool ${pool} is there already, with ${taken.account}. Give another name, or change its account with \`mstack account use\`` })
  }
  return yield* withPool(opened, provider, account, pool, projects)
})

/** The account that this one is, when it is there already. */
export const twinOf = ({ accounts: { accounts } }: Opened, its: Pick<Account, "identity" | "identity_sha256" | "provider">) =>
  accounts.find((one) => one.provider === its.provider && isSameIdentity(one, its))

/** The file with an account that is there and signed in again. `consent` is what the owner said now. */
export const withAgain = Effect.fnUntraced(function*(opened: Opened, { account, pool, projects, provider }: NewAccount) {
  const accounts: Accounts = { ...opened.accounts, accounts: opened.accounts.accounts.map((one) => one.id === account.id ? account : one) }
  return pool === undefined ? accounts : yield* openPool({ ...opened, accounts }, provider, account.id, pool, projects)
})

/** One key is one account: with two, it would have two limits for the month. */
const sameKey = ({ accounts: { accounts } }: Opened, { id, key }: Account) => {
  const twin = accounts.find((one) => one.id !== id && one.key !== undefined && one.key === key)
  return twin === undefined ? [] : [new Refused({ rule: "same-identity", says: `${twin.id} has the key ${key} already`, satisfy: "Give the name of another key" })]
}

/** The file with this account in it, before anybody signs in: what is refused is refused before the browser opens. */
export const withAccount = Effect.fnUntraced(function*(opened: Opened, { account, pool, projects, provider }: NewAccount) {
  const [twin] = [...sameIdentity(opened, account), ...sameKey(opened, account)]
  if (twin !== undefined) return yield* twin
  const accounts: Accounts = { ...opened.accounts, accounts: [...opened.accounts.accounts, account] }
  return pool === undefined ? accounts : yield* openPool({ ...opened, accounts }, provider, account.id, pool, projects)
})

/** The projects of a pool that is there. */
export const withProjects = Effect.fnUntraced(function*(opened: Opened, pool: PoolId, projects: Projects) {
  const its = opened.accounts.pools[pool]
  const account = opened.accounts.accounts.find(({ id }) => id === its?.account)
  if (account === undefined) {
    return yield* new Misused({ says: `there is no pool ${pool}. There is ${Object.keys(opened.accounts.pools).join(", ") || "none"}` })
  }
  return yield* withPool(opened, yield* providerNamed(opened, account.provider), account.id, pool, projects)
})
