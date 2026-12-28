import { Context, Duration, Effect, Exit, Layer, References, Schedule, Scope, Stream } from "effect"
import { SqlClient, SqlError } from "effect/sql"
import { backupTo, changedSince, database, revision, waitFor } from "../../platform/sqlite.ts"
import type { Migration } from "../../platform/sqlite.ts"
import { Unavailable } from "../schema/errors.ts"
import type { StoreOf, Writes } from "../services/store.ts"
import { defaults } from "../settings.ts"
import { sqlAsUnavailable, storeFailed } from "./failed.ts"
import { holdLease } from "./lease.ts"
import { rowsOf } from "./rows.ts"
import type { AnyTables } from "./rows.ts"
import { timeAfter } from "./time.ts"

/** Whether this fiber is inside a transaction, of this store or of another one. */
export const Inside = Context.Reference<boolean>("mstack/InsideTransaction", { defaultValue: () => false })

/** Nothing waits inside a transaction: nobody else could write until it ends. */
export const outsideTransaction = (path: string) =>
  Effect.flatMap(Inside, (inside) =>
    inside ? Effect.fail(new Unavailable({ needs: path, says: "this cannot be done inside a transaction" })) : Effect.void)

/**
 * A fiber gives the thread to others after some steps. In the middle of a transaction, another connection of this process
 * would then wait for the store without giving the thread back, and the whole process would stand still for two seconds.
 */
const withTheThread = Effect.provideService(References.PreventSchedulerYield, true)

/**
 * SQLite does not give its turn to who waits longest, so with a slow disk the two seconds may pass while others write one
 * after another. A write that did not begin did nothing: it is tried again, and between two tries this process goes on. Only the
 * beginning can find it locked, so what is inside runs once.
 */
export const againIfLocked = <A, E, R>(write: Effect.Effect<A, E, R>) =>
  Effect.retry(write, {
    while: (error) => SqlError.isSqlError(error) && error.reason._tag === "LockTimeoutError",
    schedule: Schedule.spaced("20 millis"),
    times: 4
  })

/** Made again for each try, and what a try that failed had open is closed before the next one. */
const opened = (options: Parameters<typeof database>[0]) =>
  Effect.gen(function*() {
    const scope = yield* Scope.fork(yield* Effect.scope)
    return yield* Layer.buildWithScope(database(options), scope).pipe(
      Effect.onExit((exit) => Exit.isFailure(exit) ? Scope.close(scope, exit) : Effect.void)
    )
  }).pipe(againIfLocked, Effect.mapError(storeFailed(options.path)))

const day = Duration.toMillis("1 day")

/**
 * What the two stores have in common. `path` is in a folder that is there. `tables` is typed only for who asks: inside, a
 * table is its name.
 */
export const openStore = Effect.fnUntraced(function*<T extends AnyTables>(
  { path, tables, versions, callDays }: { readonly callDays?: Effect.Effect<number, unknown>; readonly path: string; readonly tables: T; readonly versions: ReadonlyArray<Migration> }
) {
  const context = yield* opened({ path, migrations: versions })
  const sql = Context.get(context, SqlClient.SqlClient)
  const asUnavailable = sqlAsUnavailable(path)
  const { encodeAll, reads, writes } = rowsOf(sql, tables, path)

  const outside = outsideTransaction(path)

  /** `more` adds what only one of the stores can write. */
  const transactionWith = <W>(more: (tx: Writes<T>) => W) =>
  <A, E, R>(body: (tx: W) => Effect.Effect<A, E, R>): Effect.Effect<A, E | Unavailable, R> =>
    Effect.andThen(
      outside,
      sql.withTransaction(
        // Its hour is read once the store is its own, so that the hours go in the order of the transactions
        Effect.flatMap(timeAfter(0), (at) => body(more({ ...reads, ...writes, at } as unknown as Writes<T>)))
      ).pipe(withTheThread, Effect.provideService(Inside, true), againIfLocked, asUnavailable)
    ) as Effect.Effect<A, E | Unavailable, R>
  const transaction = transactionWith((tx) => tx)

  const seen = Effect.provideContext(revision, context)
  const untilFound = (look: Effect.Effect<unknown>) =>
    Effect.andThen(outside, waitFor(look).pipe(Effect.provideContext(context), asUnavailable))
  const common = {
    ...reads,
    waitFor: untilFound,
    // Each one is given after its revision was read, so a write that comes while somebody looks is one more
    changes: Stream.unfold(undefined as string | undefined, (last) =>
      Effect.gen(function*() {
        yield* outside
        if (last !== undefined) yield* Effect.provideContext(changedSince(last), context)
        return [undefined, yield* seen] as const
      }).pipe(asUnavailable)),
    lease: holdLease({ row: reads.row, transaction, waitFor: untilFound } as never),
    backup: (to: string) =>
      Effect.andThen(outside, backupTo(to).pipe(Effect.provideContext(context), Effect.mapError(storeFailed(to))))
  } as unknown as Omit<StoreOf<T, Writes<T>>, "transaction">

  // The two stores have `call`, and the one of a computer has nobody that passes each night. Looked at before, so that who
  // only reads takes no lock. If another one is writing, the next one that opens it does this
  // Project overrides can only extend retention. Read the base only if there is anything to prune.
  const old = (days: number) => Effect.map(timeAfter(-days * day), (before) => ({ at: { before } }))
  yield* Effect.gen(function*() {
    const first = yield* old(defaults.kept.call_days)
    if ((yield* reads.row("call", first)) === undefined) return
    const where = callDays === undefined ? first : yield* old(yield* callDays)
    yield* sql.withTransaction(writes.remove("call", where))
  }).pipe(Effect.ignore)

  return { sql, encodeAll, common, outside, transaction, transactionWith }
})
