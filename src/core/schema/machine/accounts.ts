import { Schema } from "effect"
import { AccountId, Amount, Day, Format, PoolId, ProjectName, ProviderId, Sha256, Text } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { Consent } from "./providers.ts"

// `~/.mstack/accounts.yaml`. It holds no key: only the name under which one is kept.

/** `file:<name>`: only the name of a key, that is in `~/.mstack/credentials/credentials.yaml`. A key itself does not fit here. */
export const KeyName = Schema.String.pipe(
  Schema.check(Schema.isPattern(/^file:[a-z0-9]+([._-][a-z0-9]+)*$/, { expected: "where the key is kept, such as file:mstack-key-1, and never the key" })),
  Schema.brand("KeyName")
)
export type KeyName = typeof KeyName.Type

export const Account = Schema.Struct({
  id: AccountId,
  provider: ProviderId,
  /** Who it is, with the address of mail cut. */
  identity: Schema.optionalKey(Schema.String.pipe(Schema.check(Schema.isPattern(/^([^@]+|[^@]*\*\*\*[^@]*@.+)$/, { expected: "an address of mail with *** in it" })))),
  /** Of the whole address. Two people may have the same cut one, so this is what is compared, and it is shown to nobody. */
  identity_sha256: Schema.optionalKey(Sha256),
  /** The folder of the owner's own program, that is signed in to the same account. */
  quota_from: Schema.optionalKey(Text),
  key: Schema.optionalKey(KeyName),
  consent: Schema.optionalKey(Schema.Record(Consent, Day)),
  monthly_usd: Schema.optionalKey(Amount)
})
export type Account = typeof Account.Type

export const Pool = Schema.Struct({ account: AccountId, projects: Schema.Union([Schema.Literal("all"), Schema.Array(ProjectName)]) })
export type Pool = typeof Pool.Type

export const Lift = Schema.Struct({ words: Text, day: Day })

export const Accounts = Schema.Struct({
  format: Format,
  accounts: Schema.Array(Account),
  pools: Schema.Record(PoolId, Pool),
  /** What the owner switched by hand. For that project and provider it wins over the pool. */
  used: Schema.optionalKey(Schema.Record(ProjectName, Schema.Record(ProviderId, AccountId))),
  /** A choice for just one pool wins over the choice for its provider. */
  by_pool: Schema.optionalKey(Schema.Record(ProjectName, Schema.Record(PoolId, AccountId))),
  /** Providers for which the owner lifted the limit on accounts working at once. */
  several: Schema.optionalKey(Schema.Record(ProviderId, Lift))
})
export type Accounts = typeof Accounts.Type

const accountOf = (file: Accounts, id: AccountId) => file.accounts.find((account) => account.id === id)

export const accountsRules: ReadonlyArray<Rule<Accounts>> = [
  {
    id: "account-once",
    satisfy: "Give each account its own id",
    broken: ({ accounts }) => accounts.flatMap(({ id }, at) => when(accounts.findIndex((one) => one.id === id) !== at, `${id} is there twice`))
  },
  {
    id: "account-key",
    satisfy: "An account with a key has `monthly_usd`, and one that signs in has neither",
    broken: ({ accounts }) => accounts.flatMap(({ id, key, monthly_usd }) => when((key === undefined) !== (monthly_usd === undefined), `${id} has only one of \`key\` and \`monthly_usd\``))
  },
  {
    id: "account-known",
    satisfy: "Name a known account of the provider or pool, and in `several` a provider of an account",
    broken: (file) => [
      ...Object.entries(file.pools).flatMap(([pool, { account }]) => when(accountOf(file, account) === undefined, `the pool ${pool} names ${account}, that does not exist`)),
      ...Object.entries(file.used ?? {}).flatMap(([project, byProvider]) =>
        Object.entries(byProvider).flatMap(([provider, account]) =>
          when(accountOf(file, account)?.provider !== provider, `${project} uses ${account} for ${provider}, and that provider has no such account`)
        )
      ),
      ...Object.entries(file.by_pool ?? {}).flatMap(([project, byPool]) =>
        Object.entries(byPool).flatMap(([pool, account]) => {
          const base = file.pools[pool as PoolId]
          return when(base === undefined || accountOf(file, account)?.provider !== accountOf(file, base.account)?.provider,
            `${project} needs an account of the provider of pool ${pool}, and names ${account}`)
        })
      ),
      ...Object.keys(file.several ?? {}).flatMap((provider) =>
        when(!file.accounts.some((one) => one.provider === provider), `there is no account of ${provider} for the lift in several`))
    ]
  }
]
