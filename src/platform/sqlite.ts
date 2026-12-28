import { SqliteClient } from "@effect/sql-sqlite-node"
import { Effect, Layer, Schedule, Schema } from "effect"
import { SqlClient } from "effect/sql"
import type { SqlError } from "effect/sql"
import { randomUUID } from "node:crypto"
import { closeSync, openSync } from "node:fs"
import { chmod, rename, rm } from "node:fs/promises"
import { DatabaseSync } from "node:sqlite"
import { Unavailable } from "../core/schema/errors.ts"
import { Locked, Locks } from "../core/services/platform.ts"

/** One step of a store, from the version before to the next. Its number is its place in the list, so none is ever removed. */
export interface Migration {
  readonly name: string
  readonly up: Effect.Effect<unknown, SqlError.SqlError, SqlClient.SqlClient>
}

/** A newer mstack wrote this file. Writing in it with older code could damage it. */
export class StoreIsNewer extends Schema.TaggedError<StoreIsNewer>()("StoreIsNewer", {
  path: Schema.String,
  version: Schema.Int,
  known: Schema.Int
}) {
  override get message() {
    return `${this.path} is at version ${this.version}, and this mstack knows up to ${this.known}`
  }
}

/** Several statements in their order, for the `up` of a migration: the driver runs only the first one of a text. */
export const statements = (all: ReadonlyArray<string>) =>
  Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* Effect.forEach(all, (one) => sql.unsafe(one), { discard: true })
  })

const versionOf = Effect.map(
  Effect.flatMap(SqlClient.SqlClient, (sql) => sql<{ user_version: number }>`PRAGMA user_version`),
  (rows) => rows[0]?.user_version ?? 0
)

/** Each step is one transaction with its number, so two programs that start at once do not run it twice. */
export const migrate = Effect.fnUntraced(function*(path: string, migrations: ReadonlyArray<Migration>) {
  const sql = yield* SqlClient.SqlClient
  const known = migrations.length
  const version = yield* versionOf
  if (version > known) return yield* new StoreIsNewer({ path, version, known })
  for (const [index, { up }] of migrations.entries()) {
    if (index < version) continue
    yield* sql.withTransaction(Effect.gen(function*() {
      if ((yield* versionOf) > index) return
      yield* up
      yield* sql.unsafe(`PRAGMA user_version = ${index + 1}`)
    }))
  }
})

/**
 * Makes the file private before SQLite does, and the files beside it take its mode. It must not open one that is
 * there: closing it would free every lock that this process has on it.
 */
const createPrivate = (path: string) => {
  try {
    closeSync(openSync(path, "wx", 0o600))
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
  }
}

const reason = (path: string) => (error: unknown) => new Unavailable({ needs: path, says: (error as Error).message })

/**
 * Opens a store and brings it to the last version. WAL, `synchronous=FULL` and two seconds of patience with another
 * writer. `sql.withTransaction` begins with `BEGIN IMMEDIATE`, so what it reads is still true when it writes.
 */
export const database = (options: { readonly path: string; readonly migrations: ReadonlyArray<Migration> }) =>
  Layer.effectDiscard(Effect.gen(function*() {
    const sql = yield* SqlClient.SqlClient
    yield* sql`PRAGMA synchronous = FULL`
    yield* migrate(options.path, options.migrations)
  })).pipe(
    Layer.provideMerge(SqliteClient.layer({ filename: options.path, busyTimeout: "2 seconds" })),
    Layer.provide(Layer.effectDiscard(Effect.try({ try: () => createPrivate(options.path), catch: reason(options.path) })))
  )

/** Changes when anybody writes: `data_version` counts what other connections do, and `total_changes` what this one does. */
export const revision = Effect.map(
  Effect.flatMap(
    SqlClient.SqlClient,
    (sql) => sql<{ others: number; own: number }>`SELECT data_version AS others, total_changes() AS own FROM pragma_data_version`
  ),
  (rows) => `${rows[0]?.others}/${rows[0]?.own}`
)

/** Waits until the store is not at that revision. It looks four times a second. */
export const changedSince = (seen: string) =>
  revision.pipe(Effect.repeat({ while: (now) => now === seen, schedule: Schedule.spaced("250 millis") }), Effect.asVoid)

/** Runs `look` now and after each change of the store, until it finds something. */
export const waitFor = <A, E, R>(look: Effect.Effect<A | undefined, E, R>) =>
  Effect.gen(function*() {
    while (true) {
      // Read before looking: a write between the two is then seen as a change.
      const seen = yield* revision
      const found = yield* look
      if (found !== undefined) return found
      yield* changedSince(seen)
    }
  })

/** A copy of the store as it is now, whole or not at all, while others go on writing. */
export const backupTo = Effect.fnUntraced(function*(path: string) {
  const sql = yield* SqliteClient.SqliteClient
  const beside = `${path}.${randomUUID()}.tmp`
  const attempt = (work: () => Promise<void>) => Effect.tryPromise({ try: work, catch: reason(path) })
  yield* Effect.try({ try: () => createPrivate(beside), catch: reason(path) })
  yield* sql.backup(beside).pipe(
    Effect.andThen(attempt(async () => {
      await chmod(beside, 0o600)
      await rename(beside, path)
    })),
    Effect.ensuring(Effect.promise(() => rm(beside, { force: true })))
  )
})

const isBusy = (error: unknown) => ((error as { errcode?: number }).errcode ?? 0) % 256 === 5

/** The lock is a transaction that never writes. The system drops it when the process dies, so nobody cleans anything. */
const tryHold = (path: string) =>
  Effect.acquireRelease(
    Effect.try({
      try: () => {
        createPrivate(path)
        const db = new DatabaseSync(path)
        try {
          db.exec("PRAGMA busy_timeout = 0; BEGIN EXCLUSIVE")
          return db
        } catch (error) {
          db.close()
          throw error
        }
      },
      catch: (error) => isBusy(error) ? new Locked({ path }) : reason(path)(error)
    }),
    (db) => Effect.sync(() => db.close())
  ).pipe(Effect.asVoid)

export const layerLocks = Layer.succeed(Locks, { tryHold })
