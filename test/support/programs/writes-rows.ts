// Opens a store at the same time as others, brings it to its version, and writes in it.
//   node writes-rows.ts <database> <who> <how many>
import { Effect } from "effect"
import { SqlClient } from "effect/sql"
import { database } from "../../../src/platform/sqlite.ts"
import { countingStore } from "../counting-store.ts"

const [path, who, count] = process.argv.slice(2)

const program = Effect.gen(function*() {
  const sql = yield* SqlClient.SqlClient
  for (let index = 0; index < Number(count); index++) {
    // Two statements that lose an update if another writer gets in between.
    yield* sql.withTransaction(Effect.gen(function*() {
      const [row] = yield* sql<{ total: number }>`SELECT total FROM counter`
      yield* sql`UPDATE counter SET total = ${row!.total + 1}`
      yield* sql`INSERT INTO entry ${sql.insert({ who: who!, number: index })}`
    }))
  }
})

await Effect.runPromise(program.pipe(Effect.provide(database({ path: path!, migrations: countingStore }))))
