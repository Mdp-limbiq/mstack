import { Effect } from "effect"
import { SqlError } from "effect/sql"
import { Unavailable } from "../schema/errors.ts"

/** What SQLite said, without the words that the driver puts before. */
const said = (error: unknown): string => {
  const cause = SqlError.isSqlError(error) ? (error.reason.cause as { readonly message?: unknown } | undefined) : undefined
  return typeof cause?.message === "string" ? cause.message : String((error as { readonly message?: unknown }).message ?? error)
}

export const storeFailed = (path: string) => (error: unknown): Unavailable =>
  error instanceof Unavailable ? error : new Unavailable({ needs: path, says: said(error) })

/** The errors of SQLite as `Unavailable`. The ones of whoever uses the store pass as they are. */
export const sqlAsUnavailable = (path: string) => <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.mapError(effect, (error) =>
    SqlError.isSqlError(error) ? storeFailed(path)(error) : error as Exclude<E, SqlError.SqlError>)
