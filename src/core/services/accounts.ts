import { Context } from "effect"
import type { Effect, Redacted } from "effect"
import type { Refused, Unavailable } from "../schema/errors.ts"
import type { AccountId, PoolId, ProjectName, ProviderId, Time } from "../schema/ids.ts"
import type { Account, Accounts as AccountsFile } from "../schema/machine/accounts.ts"
import type { Provider } from "../schema/machine/providers.ts"
import type { AccountStateRow, AccountWindowRow } from "../schema/tables/index.ts"
import type { FileFailed } from "./platform.ts"

export type AccountsError = Refused | FileFailed | Unavailable

export interface AccountNow {
  readonly account: Account
  readonly provider: Provider
  readonly state: AccountStateRow
  readonly windows: ReadonlyArray<AccountWindowRow>
}

/** How a turn ended for its account. */
export type TurnEnd =
  | { readonly _tag: "Good" }
  | { readonly _tag: "SlowDown" }
  /** The code that the provider gave, and when it says that it comes back. */
  | { readonly _tag: "Spent"; readonly code: string | null; readonly resets_at: Time | null }

/**
 * Which account a role uses, and what is known of it. Implemented in `src/core/accounts`, by A7 for one account of
 * each provider and whole by B5. The programs of `account` run in a shell with it, so it needs no dsh.
 */
export class Accounts extends Context.Service<Accounts, {
  /** `~/.mstack/accounts.yaml`. */
  readonly file: Effect.Effect<AccountsFile, AccountsError>
  /** Under the lock of the file, written beside and renamed. Refuses what breaks `accountsRules`. */
  readonly change: <A, E, R>(
    edit: (file: AccountsFile) => Effect.Effect<readonly [AccountsFile, A], E, R>
  ) => Effect.Effect<A, E | AccountsError, R>
  /** `providers.yaml`. */
  readonly providers: Effect.Effect<ReadonlyArray<Provider>, AccountsError>
  readonly provider: (id: ProviderId) => Effect.Effect<Provider, AccountsError>
  /** The one of the pool, or the one that the owner chose by hand for this project and provider. Refuses with `pool-not-open`. */
  readonly ofPool: (project: ProjectName, pool: PoolId) => Effect.Effect<Account, AccountsError>
  readonly now: (account: AccountId) => Effect.Effect<AccountNow, AccountsError>
  /** After each turn: its places, and whether it is spent. */
  readonly turnEnded: (account: AccountId, end: TurnEnd) => Effect.Effect<void, Unavailable>
  /** Somebody saw it answer. */
  readonly opened: (account: AccountId) => Effect.Effect<void, Unavailable>
  /** Reads what is left, where it can be read. What fails is kept in its row, and is no error. */
  readonly readLeft: (account: AccountId) => Effect.Effect<ReadonlyArray<AccountWindowRow>, AccountsError>
}>()("mstack/Accounts") {}

// ---------------------------------------------------------------- credentials

/** What a provider gave when the owner signed in, or a key. Only its own adapter knows what is inside. */
export interface Credential {
  readonly secret: Redacted.Redacted<string>
  /** Null: there is nothing to renew. */
  readonly renew_at: Time | null
}

/**
 * The sign-ins of the computer, one for all the projects. Implemented by A7, `src/dsh/accounts`.
 *
 * Two renewals at once can end the sign-in, so only who holds the lock of dsh's document renews, and the others
 * wait and read what it wrote.
 */
export class Credentials extends Context.Service<Credentials, {
  /**
   * The one that works now. When it is time, it calls `renew` with the last one, at most once in the whole computer, and
   * keeps the new one before giving it. Refuses with `not-signed-in`, and so does `renew` when the provider ended the
   * sign-in: then nobody asks for it again until the owner signs in.
   */
  readonly current: (
    account: Account,
    renew: (old: Credential) => Effect.Effect<Credential, Refused | Unavailable>
  ) => Effect.Effect<Credential, AccountsError>
  /** The provider refused this one. The next `current` renews it, unless somebody already did. */
  readonly refused: (account: Account, credential: Credential) => Effect.Effect<void, FileFailed | Unavailable>
  readonly keep: (account: Account, credential: Credential) => Effect.Effect<void, FileFailed | Unavailable>
  readonly isThere: (account: Account) => Effect.Effect<boolean, FileFailed | Unavailable>
  readonly remove: (account: Account) => Effect.Effect<void, FileFailed | Unavailable>
}>()("mstack/Credentials") {}
