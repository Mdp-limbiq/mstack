import { describe, expect, it } from "@effect/vitest"
import { Effect, Fiber, Layer, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { TestClock } from "effect/testing"
import { statSync } from "node:fs"
import { join } from "node:path"
import { countingStore } from "../../test/support/counting-store.ts"
import { Files, Locks, Processes } from "../core/services/platform.ts"
import { layer as filesLayer } from "./files.ts"
import { layer as processLayer } from "./process.ts"
import { backupTo, changedSince, database, layerLocks, migrate, revision, statements, waitFor } from "./sqlite.ts"

const services = Layer.mergeAll(filesLayer, processLayer, layerLocks)
const programs = join(import.meta.dirname, "../../test/support/programs")

const newPath = Effect.gen(function*() {
  const files = yield* Files
  return join(yield* files.temporaryFolder("store-"), "state.db")
})
const open = (path: string, migrations = countingStore) => database({ path, migrations })
const total = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  return (yield* sql<{ total: number }>`SELECT total FROM counter`)[0]!.total
})
const add = Effect.flatMap(SqlClient.SqlClient, (sql) => sql`UPDATE counter SET total = total + 1`)

describe("a store", () => {
  it.live("is private, in WAL, with every commit on the disk and two seconds of patience", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      yield* Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        yield* add
        expect(yield* sql`PRAGMA journal_mode`).toEqual([{ journal_mode: "wal" }])
        expect(yield* sql`PRAGMA synchronous`).toEqual([{ synchronous: 2 }])
        expect(yield* sql`PRAGMA busy_timeout`).toEqual([{ timeout: 2000 }])
        for (const each of [path, `${path}-wal`, `${path}-shm`]) expect(statSync(each).mode & 0o777).toBe(0o600)
      }).pipe(Effect.provide(open(path)))
    }).pipe(Effect.provide(services)))

  it.live("processes that open it at once and write at once lose nothing", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      const processes = yield* Processes
      const writers = ["a", "b", "c"]
      const results = yield* Effect.forEach(
        writers,
        (who) => processes.run(process.execPath, [join(programs, "writes-rows.ts"), path, who, "200"]),
        { concurrency: 3 }
      )
      expect(results).toEqual(writers.map(() => ({ exitCode: 0, stdout: "", stderr: "" })))
      yield* Effect.gen(function*() {
        const sql = yield* SqlClient.SqlClient
        expect(yield* total).toBe(600)
        expect(yield* sql`SELECT who, count(DISTINCT number) AS rows FROM entry GROUP BY who ORDER BY who`).toEqual(
          writers.map((who) => ({ who, rows: 200 }))
        )
      }).pipe(Effect.provide(open(path)))
    }).pipe(Effect.provide(services)))

  it.live("a transaction that fails leaves nothing", () =>
    Effect.gen(function*() {
      const sql = yield* SqlClient.SqlClient
      yield* Effect.flip(sql.withTransaction(Effect.andThen(add, Effect.fail("no"))))
      expect(yield* total).toBe(0)
    }).pipe(Effect.provide(Layer.unwrap(Effect.map(newPath, (path) => open(path)))), Effect.provide(services)))

  it.live("a migration that fails leaves the version before, and the next start goes on from there", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      const broken = [countingStore[0]!, {
        name: "entry",
        up: statements(["CREATE TABLE entry (who TEXT) STRICT", "not sql"])
      }]
      yield* Effect.flip(Effect.provide(total, open(path, broken)))
      const version = Effect.flatMap(SqlClient.SqlClient, (sql) => sql`PRAGMA user_version`)
      expect(yield* Effect.provide(version, open(path, countingStore.slice(0, 1)))).toEqual([{ user_version: 1 }])
      expect(yield* Effect.provide(version, open(path))).toEqual([{ user_version: 2 }])
    }).pipe(Effect.provide(services)))

  it.live("a store of a newer mstack is refused and not touched", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      yield* Effect.provide(add, open(path))
      const error = yield* Effect.flip(
        Effect.provide(migrate(path, countingStore.slice(0, 1)), open(path))
      )
      expect(error).toMatchObject({ _tag: "StoreIsNewer", version: 2, known: 1 })
      expect(yield* Effect.provide(total, open(path))).toBe(1)
    }).pipe(Effect.provide(services)))

  it.live("a copy is whole and private", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      yield* Effect.provide(Effect.andThen(add, backupTo(`${path}.copy`)), open(path))
      expect(statSync(`${path}.copy`).mode & 0o777).toBe(0o600)
      expect(yield* Effect.provide(total, open(`${path}.copy`))).toBe(1)
      const files = yield* Files
      expect((yield* files.list(join(path, ".."))).filter((name) => name.endsWith(".tmp"))).toEqual([])
    }).pipe(Effect.provide(services)))
})

describe("waiting for a change", () => {
  // Two connections, as two programs have.
  const other = <A, E>(path: string, effect: Effect.Effect<A, E, SqlClient.SqlClient>) =>
    Effect.scoped(Effect.provide(effect, open(path)))

  it.effect("ends with what another connection wrote, and with what this one wrote", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      yield* Effect.gen(function*() {
        for (const write of [other(path, add), add]) {
          const waiting = yield* Effect.forkChild(changedSince(yield* revision), { startImmediately: true })
          yield* TestClock.adjust("1 second")
          expect(waiting.pollUnsafe()).toBeUndefined()
          yield* write
          yield* TestClock.adjust("250 millis")
          yield* Fiber.join(waiting)
        }
      }).pipe(Effect.provide(open(path)))
    }).pipe(Effect.provide(services)))

  it.effect("looks again after each change until it finds", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      yield* Effect.gen(function*() {
        const two = Effect.map(total, (now) => now >= 2 ? now : undefined)
        const waiting = yield* Effect.forkChild(waitFor(two), { startImmediately: true })
        yield* other(path, add)
        yield* TestClock.adjust("250 millis")
        expect(waiting.pollUnsafe()).toBeUndefined()
        yield* other(path, add)
        yield* TestClock.adjust("250 millis")
        expect(yield* Fiber.join(waiting)).toBe(2)
      }).pipe(Effect.provide(open(path)))
    }).pipe(Effect.provide(services)))
})

describe("a lock", () => {
  it.live("is of one at a time, and free again when its scope closes", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      const locks = yield* Locks
      yield* Effect.scoped(Effect.gen(function*() {
        yield* locks.tryHold(path)
        expect((yield* Effect.flip(locks.tryHold(path)))._tag).toBe("Locked")
      }))
      yield* locks.tryHold(path)
      expect(statSync(path).mode & 0o777).toBe(0o600)
    }).pipe(Effect.provide(services)))

  it.live("is free after kill -9 of the process that had it", () =>
    Effect.gen(function*() {
      const path = yield* newPath
      const locks = yield* Locks
      const processes = yield* Processes
      const holder = yield* processes.start(process.execPath, [join(programs, "holds-a-lock.ts"), path])
      yield* holder.stdout.pipe(Stream.take(1), Stream.runDrain)
      expect((yield* Effect.flip(locks.tryHold(path)))._tag).toBe("Locked")
      process.kill(holder.pid, "SIGKILL")
      yield* holder.exitCode
      yield* locks.tryHold(path)
    }).pipe(Effect.provide(services)))

  it.live("a place where it cannot be written is not a lock of somebody", () =>
    Effect.gen(function*() {
      const locks = yield* Locks
      expect((yield* Effect.flip(locks.tryHold("/no/such/folder/lock")))._tag).toBe("Unavailable")
    }).pipe(Effect.provide(services)))
})
