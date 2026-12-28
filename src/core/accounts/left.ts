import { Clock, Effect } from "effect"
import { importModule } from "../../modules.ts"
import type { Place } from "../program/place.ts"
import { Unavailable } from "../schema/errors.ts"
import { Time } from "../schema/ids.ts"
import type { AccountId } from "../schema/ids.ts"
import type { Account, Provider } from "../schema/machine/index.ts"
import type { AccountWindowRow } from "../schema/tables/index.ts"
import type { Credentials } from "../services/accounts.ts"
import type { Files, Processes } from "../services/platform.ts"

/** One window of an account, as its provider says it. */
export type Left = Pick<AccountWindowRow, "window" | "minutes" | "used_percent" | "amount" | "currency" | "resets_at">

/**
 * What asks one source how much is left. It is the `default` of `src/dsh/accounts/left/<source>.ts`, and `source` is the
 * name that the provider's row has in `left`.
 */
export type LeftReader = (account: Account, provider: Provider) => Effect.Effect<
  ReadonlyArray<Left>,
  Unavailable,
  Files | Processes | Place | Credentials
>

export type LoadReader = (source: string) => Promise<{ readonly default: unknown }> | undefined
export const loadReader: LoadReader = (source) => importModule(`dsh/accounts/left/${source}`)

const nothing = { minutes: null, used_percent: null, amount: null, currency: null, resets_at: null, read_at: null }

/** The rows that go in place of the ones that there are. An old figure keeps its hour, and gets the reason beside it. */
export const readRows = (load: LoadReader, account: Account, provider: Provider, known: ReadonlyArray<AccountWindowRow>) =>
  Effect.gen(function*() {
    const { left } = provider
    if (left === null) return known
    const module = load(left.source)
    if (module === undefined) return yield* new Unavailable({ needs: left.source, says: "this build of mstack has no reader for it" })
    const reader = (yield* Effect.promise(() => module)).default as LeftReader
    const read_at = Time.make(new Date(yield* Clock.currentTimeMillis).toISOString())
    return (yield* reader(account, provider)).map((one): AccountWindowRow => ({ ...one, account: account.id, read_at, source: left.source, error: null }))
  }).pipe(Effect.catch(({ message }) => Effect.succeed(withError(account.id, provider, known, message))))

const withError = (account: AccountId, { left }: Provider, known: ReadonlyArray<AccountWindowRow>, error: string): ReadonlyArray<AccountWindowRow> => {
  const source = left?.source ?? "counted"
  const its = known.filter((one) => one.source === source)
  return its.length > 0
    ? its.map((one) => ({ ...one, error }))
    : [{ ...nothing, account, window: left?.gives[0] ?? "left", source, error }]
}
