import { Result } from "effect"
import { Refused, Unavailable } from "../schema/errors.ts"
import { PoolId } from "../schema/ids.ts"
import type { AccountId, ProjectName, ProviderId } from "../schema/ids.ts"
import type { Account, Provider } from "../schema/machine/index.ts"
import type { Opened } from "./machine-files.ts"

// Which account each pool is for a project, and how many of one provider work at once.

export const poolsOf = ({ accounts }: Opened, project: string): ReadonlyArray<PoolId> =>
  Object.entries(accounts.pools)
    .filter(([, { projects }]) => projects === "all" || projects.some((one) => one === project))
    .map(([pool]) => PoolId.make(pool))

/** The owner's choice for this pool comes first, then the one for its provider, then the pool itself. */
export const accountOf = ({ accounts }: Opened, project: string, pool: string): Account | undefined => {
  const byId = (id: AccountId | undefined) => accounts.accounts.find((one) => one.id === id)
  const its = byId(accounts.pools[pool as PoolId]?.account)
  if (its === undefined) return undefined
  const choice = byId(accounts.by_pool?.[project as ProjectName]?.[pool as PoolId])
  return choice?.provider === its.provider ? choice : byId(accounts.used?.[project as ProjectName]?.[its.provider]) ?? its
}

/** The package limit holds unless the owner lifted it for this provider on this computer. */
export const activeAccounts = ({ accounts }: Opened, provider: Provider) =>
  Object.hasOwn(accounts.several ?? {}, provider.id) ? null : provider.active_accounts

export const providerOf = ({ providers }: Opened, id: ProviderId): Result.Result<Provider, Unavailable> => {
  const found = providers.find((one) => one.id === id)
  return found === undefined
    ? Result.fail(new Unavailable({ needs: "providers.yaml", says: `it has no row for ${id}, and an account of ${id} is open` }))
    : Result.succeed(found)
}

/** The accounts of a provider that these projects may be using now. */
export const inUse = (opened: Opened, provider: ProviderId, projects: Iterable<string>): ReadonlySet<AccountId> =>
  new Set([...new Set(projects)].flatMap((project) =>
    poolsOf(opened, project).flatMap((pool) => {
      const account = accountOf(opened, project, pool)
      return account?.provider === provider ? [account.id] : []
    })
  ))

/** In words that go after "it has no pool": the ones that there are. */
export const saidPools = (pools: ReadonlyArray<string>) => pools.length === 0 ? "No pool is open for this project" : `The ones that are open: ${pools.join(", ")}`

/** The whole address decides. One that was written without it has only the cut one. */
export const isSameIdentity = (one: Pick<Account, "identity" | "identity_sha256">, other: Pick<Account, "identity" | "identity_sha256">) =>
  one.identity_sha256 !== undefined && other.identity_sha256 !== undefined
    ? one.identity_sha256 === other.identity_sha256
    : one.identity !== undefined && one.identity === other.identity

/** One account that is counted as two has its quota counted twice. */
export const sameIdentity = ({ accounts }: Opened, account: Account): ReadonlyArray<Refused> => {
  const twin = accounts.accounts.find((one) =>
    one.id !== account.id && one.provider === account.provider && isSameIdentity(one, account)
  )
  return twin === undefined ? [] : [
    new Refused({
      rule: "same-identity",
      says: `${account.id} and ${twin.id} are the same account of ${account.provider}`,
      satisfy: "The owner takes one of the two out of accounts.yaml"
    })
  ]
}

export const tooMany = (opened: Opened, provider: Provider, projects: Iterable<string>): ReadonlyArray<Refused> => {
  const limit = activeAccounts(opened, provider)
  const used = inUse(opened, provider.id, projects)
  return limit === null || used.size <= limit ? [] : [
    new Refused({
      rule: "too-many-accounts",
      says: `${provider.id} allows ${limit} at once, and the pools of this computer use ${[...used].join(", ")}`,
      satisfy: `Only the owner chooses which stays or lifts the limit with \`mstack account use ${provider.id} <account> --several\``
    })
  ]
}
