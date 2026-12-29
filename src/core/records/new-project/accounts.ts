import { Result } from "effect"
import { Refused } from "../../schema/errors.ts"
import type { AccountId, PoolId, ProjectName, ProviderId } from "../../schema/ids.ts"
import type { Accounts } from "../../schema/machine/index.ts"
import type { RoleRow } from "../../schema/records/index.ts"
import type { Opened } from "../machine-files.ts"
import { accountOf, activeAccounts, inUse, poolsOf, providerOf } from "../opened.ts"

// With which accounts a project starts.

export const refuseNoAccount = (opened: Opened, project: string): Refused | undefined =>
  poolsOf(opened, project).length > 0 ? undefined : new Refused({
    rule: "no-account",
    says: `no account is open for ${project}`,
    satisfy: `The owner opens one with \`mstack account add <provider> --pool main --projects all\`, or lets it use one with \`mstack account pool <name> --projects ${project}\``
  })

export interface Taken {
  readonly provider: ProviderId
  readonly account: AccountId
  readonly instead: AccountId
}

/** Where a provider allows only some at once, a project that starts takes one that the others are using. */
export const takeTheirs = (opened: Opened, project: string) =>
  Result.gen(function*() {
    const others = opened.projects.projects.filter(({ host, name }) => host === null && name !== project).map(({ name }) => name)
    const taken = new Map<ProviderId, Taken>()
    for (const pool of poolsOf(opened, project)) {
      const its = accountOf(opened, project, pool)
      if (its === undefined || taken.has(its.provider)) continue
      const limit = activeAccounts(opened, yield* providerOf(opened, its.provider))
      if (limit === null) continue
      const theirs = inUse(opened, its.provider, others)
      const [first] = theirs
      if (first === undefined || theirs.has(its.id) || theirs.size < limit) continue
      taken.set(its.provider, { provider: its.provider, account: first, instead: its.id })
    }
    return [...taken.values()] as ReadonlyArray<Taken>
  })

export const withTaken = (accounts: Accounts, project: ProjectName, taken: ReadonlyArray<Taken>): Accounts =>
  taken.length === 0 ? accounts : {
    ...accounts,
    used: {
      ...accounts.used,
      [project]: { ...accounts.used?.[project], ...Object.fromEntries(taken.map(({ account, provider }) => [provider, account])) }
    }
  }

/**
 * The row with which the general CTO starts, when nobody wrote one: the first model of the first pool. That is the one that
 * its provider says in `starts_with`, because the catalogue goes by the alphabet. A provider that does not say its models
 * leaves it for the controller. The owner can change it like any other row.
 */
export const firstRow = (opened: Opened, project: string): RoleRow | undefined => {
  const pool: PoolId | undefined = poolsOf(opened, project)[0]
  const account = pool === undefined ? undefined : accountOf(opened, project, pool)
  const { prices, starts_with } = opened.providers.find(({ id }) => id === account?.provider) ?? {}
  const model = starts_with !== undefined && Object.hasOwn(prices ?? {}, starts_with) ? starts_with : Object.keys(prices ?? {})[0]
  return pool === undefined || model === undefined ? undefined : { model, effort: "high", pool }
}
