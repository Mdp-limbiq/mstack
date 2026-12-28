import { SqliteClient } from "@effect/sql-sqlite-node"
import { Context, Effect, Layer, Scope, Stream } from "effect"
import { SqlClient } from "effect/sql"
import { sha256 } from "../../src/core/schema/hash.ts"
import { machineTables, projectTables } from "../../src/core/schema/tables/index.ts"
import { CallLog } from "../../src/core/services/call-log.ts"
import { FileFailed } from "../../src/core/services/platform.ts"
import { MachineStore, Store, Stores } from "../../src/core/services/store.ts"
import type { KeptText, MachineTables, ProjectStore, StoreOf, Writes } from "../../src/core/services/store.ts"
import { sqlAsUnavailable, storeFailed } from "../../src/core/state/failed.ts"
import { holdLease } from "../../src/core/state/lease.ts"
import { Inside, outsideTransaction } from "../../src/core/state/open.ts"
import { projectWrites } from "../../src/core/state/project-writes.ts"
import { mailboxReads, rowsOf } from "../../src/core/state/rows.ts"
import type { AnyTables } from "../../src/core/state/rows.ts"
import { timeAfter } from "../../src/core/state/time.ts"
import { backupTo, migrate, statements } from "../../src/platform/sqlite.ts"

// The stores in memory, for the pieces that need one and are not `src/core/state`: its statements, its writes and its
// leases, over a SQLite with no file. Whoever waits is told by the write itself, and so a test with a clock of its own does
// not have to move it. Each store that is built starts empty. src/core/state/store.test.ts holds the two to the same.

type Values = Readonly<Record<string, unknown>>
interface Choose {
  readonly order?: ReadonlyArray<string>
  readonly limit?: number
}

const path = "the store in memory"
const outside = outsideTransaction(path)

const shuffled = <A>(all: ReadonlyArray<A>): ReadonlyArray<A> =>
  all.map((one) => [Math.random(), one] as const).sort(([a], [b]) => a - b).map(([, one]) => one)

/** So that nobody counts on an order that they did not ask for: the ones that are equal in `order` come in any. */
const inAnyOrder = (rows: ReturnType<typeof rowsOf>["reads"]["rows"]) => (table: string, where?: Values, { limit, order = [] }: Choose = {}) =>
  Effect.map(rows(table, where, { order }), (found) => {
    const equal = Map.groupBy(found as ReadonlyArray<Values>, (row) => JSON.stringify(order.map((one) => row[one.replace(/^-/, "")])))
    return [...equal.values()].flatMap(shuffled).slice(0, limit)
  })

const makeTables = Effect.fnUntraced(function*(tables: AnyTables) {
  const context = yield* Layer.build(SqliteClient.layer({ filename: ":memory:", disableWAL: true }))
  const sql = Context.get(context, SqlClient.SqlClient)
  yield* migrate(":memory:", [{ name: "all", up: statements(Object.values(tables).flatMap((one) => one.sql)) }]).pipe(
    Effect.provideContext(context)
  )
  const { encodeAll, reads: inOrder, writes } = rowsOf(sql, tables, path)
  const rows = inAnyOrder(inOrder.rows)
  const reads = {
    rows,
    row: (table: string, where: Values, choose: Choose = {}) => Effect.map(rows(table, where, { ...choose, limit: 1 }), ([first]) => first)
  }

  let version = 0
  const looking = new Set<() => void>()

  /** `more` adds what only one of the stores can write. */
  const transactionWith = <W>(more: (tx: Writes<any>) => W) => <A, E, R>(body: (tx: W) => Effect.Effect<A, E, R>) =>
    Effect.gen(function*() {
      yield* outside
      const done = yield* sql.withTransaction(
        Effect.flatMap(timeAfter(0), (at) => body(more({ ...reads, ...writes, at } as unknown as Writes<any>)))
      ).pipe(Effect.provideService(Inside, true), sqlAsUnavailable(path))
      version += 1
      for (const look of [...looking]) look()
      return done
    })
  const transaction = transactionWith((tx) => tx)

  /** Ends when the store is not at that version. */
  const after = (seen: number) =>
    Effect.callback<void>((resume) => {
      const look = () => {
        if (version === seen) return
        looking.delete(look)
        resume(Effect.void)
      }
      looking.add(look)
      look()
      return Effect.sync(() => looking.delete(look))
    })

  const waitFor = <A, E, R>(look: Effect.Effect<A | undefined, E, R>) =>
    Effect.gen(function*() {
      yield* outside
      while (true) {
        const seen = version
        const found = yield* look
        if (found !== undefined) return found
        yield* after(seen)
      }
    })

  const common = {
    ...reads,
    waitFor,
    changes: Stream.unfold(-1, (seen) => outside.pipe(Effect.andThen(after(seen)), Effect.map(() => [undefined, version] as const))),
    lease: holdLease({ row: reads.row, transaction, waitFor } as never),
    backup: (to: string) => Effect.andThen(outside, backupTo(to).pipe(Effect.provideContext(context), Effect.mapError(storeFailed(to))))
  }
  return { common, encodeAll, sql, transaction, transactionWith }
})

export const makeStore = Effect.gen(function*() {
  const { common, encodeAll, sql, transactionWith } = yield* makeTables(projectTables)
  const texts = new Map<string, string>()

  const leaveText = (text: string) =>
    Effect.sync((): KeptText => {
      const hash = sha256(text)
      texts.set(`texts/${hash}`, text)
      return { path: `texts/${hash}`, sha256: hash }
    })

  const readText = Effect.fnUntraced(function*({ path: file, sha256: hash }: KeptText) {
    const text = texts.get(file)
    if (text === undefined) return yield* new FileFailed({ path: file, reason: "NotFound", why: "it is not there" })
    if (sha256(text) !== hash) return yield* storeFailed(file)(new Error("it is not the text that was kept"))
    return text
  })

  const store = {
    ...common,
    ...mailboxReads(sql, path),
    transaction: transactionWith(projectWrites({ path, sql, encodeAll, leaveText, readText })),
    keepText: (text: string) =>
      outside.pipe(
        Effect.mapError(({ says }) => new FileFailed({ path: "texts", reason: "Other", why: says })),
        Effect.andThen(leaveText(text))
      ),
    readText: (kept: KeptText) => Effect.andThen(outside, readText(kept))
  }
  return store as unknown as ProjectStore
}).pipe(Effect.orDie)

export const makeMachineStore = Effect.map(makeTables(machineTables), ({ common, transaction }) =>
  ({ ...common, transaction }) as unknown as StoreOf<MachineTables, Writes<MachineTables>>).pipe(Effect.orDie)

const makeCallLog = Effect.map(Store, (store) =>
  CallLog.of({
    find: (request_id) =>
      Effect.map(store.row("call", { request_id }), (row) =>
        row === undefined || row.output === null ? undefined : { ...row, output: row.output }),
    keep: (call) => store.transaction((tx) => tx.keepCall(call)).pipe(Effect.catchTag("AlreadyKept", () => Effect.void)),
    end: ({ failure, ...call }) =>
      store.transaction((tx) =>
        Effect.gen(function*() {
          const known = yield* tx.row("call", { request_id: call.request_id })
          const kept = known === undefined || known.output === null
            ? { output: null }
            : { output: known.output, exit_code: known.exit_code }
          yield* tx.put("call", { ...call, ...kept, failure: failure?.fingerprint ?? null, at: tx.at })
          if (failure === null) return
          const before = yield* tx.row("failure", { fingerprint: failure.fingerprint })
          yield* tx.put("failure", {
            ...failure,
            first_at: before?.first_at ?? tx.at,
            last_at: tx.at,
            count: (before?.count ?? 0) + 1
          })
        })
      )
  }))

/** `Store`, and the `CallLog` over it. */
export const layerStore = Layer.effect(CallLog, makeCallLog).pipe(Layer.provideMerge(Layer.effect(Store, makeStore)))

export const layerMachineStore = Layer.effect(MachineStore, makeMachineStore)

/** One for each folder, and the same one each time that it is opened. */
export const layerStores = Layer.effect(
  Stores,
  Effect.gen(function*() {
    const scope = yield* Effect.scope
    const made = new Map<string, ProjectStore>()
    return {
      open: (folder) =>
        Effect.gen(function*() {
          yield* outsideTransaction(folder)
          const store = made.get(folder) ?? (yield* Effect.provideService(makeStore, Scope.Scope, scope))
          made.set(folder, store)
          return store
        })
    }
  })
)
