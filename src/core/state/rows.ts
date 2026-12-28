import { Effect, Schema } from "effect"
import type { SqlClient } from "effect/sql"
import { Unavailable } from "../schema/errors.ts"
import { EventKind } from "../schema/events.ts"
import { Time } from "../schema/ids.ts"
import { messageKindNames } from "../schema/messages.ts"
import type { SkippedPost, UnknownMessages } from "../services/store.ts"
import { storeFailed } from "./failed.ts"

// Every statement over the tables: the values go in and come out by the schema of each column. The types of what is
// asked are the ones of src/core/services/store.ts, and here a table is a name.

type Codec = Schema.Codec<unknown, unknown>
type Values = Readonly<Record<string, unknown>>

export interface AnyTable {
  readonly sql: ReadonlyArray<string>
  readonly row: { readonly Type: object; readonly fields: Readonly<Record<string, unknown>> }
}
export type AnyTables = Readonly<Record<string, AnyTable>>

interface Choose {
  readonly order?: ReadonlyArray<string>
  readonly limit?: number
}

const operators = { in: "in", not: "is not", after: ">", before: "<" } as const
type Operator = keyof typeof operators

const operatorOf = (value: unknown): readonly [Operator, unknown] | undefined => {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return undefined
  const [first, ...others] = Object.entries(value)
  return first !== undefined && others.length === 0 && Object.hasOwn(operators, first[0]) ? first as [Operator, unknown] : undefined
}

const isTime = (field: unknown): boolean =>
  field === Time || ((field as { readonly members?: ReadonlyArray<unknown> }).members?.some(isTime) ?? false)

/** It has one row, whatever its key says. */
const oneRow = "bus_cursor"
const isEventKind = Schema.is(EventKind)
const knownEvent = (one: Values) => isEventKind(one.kind)

/** Older mail is expected. Only a kind that we have never understood needs a flag at startup. */
const retired = ["piece.ready", "change.approve", "architecture.asked", "architecture.ready", "change.rethink"]
export const mailboxReads = (sql: SqlClient.SqlClient, path: string) => {
  const known = sql.in("kind", [...messageKindNames, ...retired])
  const unknownMessages = sql<UnknownMessages>`
    select 'inbox' as mailbox, address, kind, count(*) as count from inbox
      where not ${known} group by address, kind
    union all
    select 'outbox', from_address, kind, count(*) from outbox
      where not ${known} group by from_address, kind`.pipe(Effect.mapError(storeFailed(path)))

  /** A skipped post must still match its labels and body before the bus can pass it over. */
  const skippedPost = (message: string) =>
    sql<SkippedPost>`select * from outbox where message = ${message} and not ${sql.in("kind", messageKindNames)}`.pipe(
      Effect.map(([one]) => one), Effect.mapError(storeFailed(path))
    )
  return { unknownMessages, skippedPost }
}

export const rowsOf = (sql: SqlClient.SqlClient, tables: AnyTables, path: string) => {
  const failed = storeFailed(path)
  const refuse = (says: string) => new Unavailable({ needs: path, says })

  const encode = Effect.fnUntraced(function*(table: string, column: string, value: unknown) {
    const field = tables[table]?.row.fields[column]
    if (field === undefined) return yield* refuse(`\`${table}\` has no column \`${column}\``)
    // Left out, a condition would take every row
    if (value === undefined) return yield* refuse(`\`${table}.${column}\` was named with no value`)
    const encoded = yield* Schema.encodeUnknownEffect(field as Codec)(value)
    // Texts sort by time only when all have the same decimals
    return isTime(field) && typeof encoded === "string" ? new Date(encoded).toISOString() : encoded
  })

  const encodeAll = (table: string, values: object) =>
    Effect.map(
      Effect.forEach(Object.entries(values), ([column, value]) =>
        Effect.map(encode(table, column, value), (encoded) => [column, encoded] as const)),
      (all): Record<string, unknown> => Object.fromEntries(all)
    )

  const encodeRow = Effect.fnUntraced(function*(table: string, row: object) {
    const missing = Object.keys(tables[table]?.row.fields ?? {}).filter((column) => !(column in row))
    if (missing.length > 0) return yield* refuse(`a row of \`${table}\` has no ${missing.join(", ")}`)
    return yield* encodeAll(table, row)
  })

  const oneCondition = Effect.fnUntraced(function*(table: string, column: string, value: unknown) {
    const [operator, given] = operatorOf(value) ?? []
    if (operator === undefined) return sql`${sql(column)} is ${yield* encode(table, column, value)}`
    if (operator !== "in") {
      return sql`${sql(column)} ${sql.literal(operators[operator])} ${yield* encode(table, column, given)}`
    }
    const all = yield* Effect.forEach(given as ReadonlyArray<unknown>, (one) => encode(table, column, one))
    const some = all.filter((one) => one !== null)
    return sql.or([
      some.length === 0 ? sql`0` : sql.in(column, some),
      ...(some.length === all.length ? [] : [sql`${sql(column)} is null`])
    ])
  })

  const condition = Effect.fnUntraced(function*(table: string, where: Values) {
    const all = yield* Effect.forEach(Object.entries(where), ([column, value]) => oneCondition(table, column, value))
    return all.length === 0 ? sql`1` : sql.and(all)
  })

  const currentDuty = (column: "duty" | "subject") =>
    sql.and(["join", "approve", "architect", "read-architecture", "decide-architecture", "fill", "plan", "close-request", "close-milestone", "models"]
      .map((kind) => sql`${sql(column)} not glob ${kind + ":*"}`))

  const rows = (table: string, where: Values = {}, { limit, order = [] }: Choose = {}) =>
    Effect.gen(function*() {
      const its = yield* condition(table, where)
      // Ignore retired 2.0.3 rows before applying the limit or decoding active roles, messages and duties.
      const active = table === "change" ? sql`and state <> 'joined'`
        : table === "session" || table === "session_time" ? sql`and role <> 'swarm-lead'`
        : table === "inbox" || table === "outbox" ? sql`and ${sql.in("kind", messageKindNames)}
            and not (kind in ('review.requested', 'review.failed') and
              (address glob 'reviewer/architecture/*' or from_address glob 'reviewer/architecture/*' or address glob 'architect/*' or from_address glob 'architect/*'))`
        : table === "duty_state" ? sql`and ${currentDuty("duty")} and waits_for is not 'pieces'`
        : table === "event" ? sql`and (kind <> 'duty.waited' or
            (${currentDuty("subject")} and json_extract(data, '$.waits_for') is not 'pieces' and json_extract(data, '$.role') is not 'swarm-lead'))`
        : sql.literal("")
      const by = order.map((one) => one.startsWith("-") ? sql`${sql(one.slice(1))} desc` : sql`${sql(one)}`)
      const select = (many: number) => sql`select * from ${sql(table)} where ${its} ${active} ${
        by.length === 0 ? sql.literal("") : sql`order by ${sql.csv(by)}`
      } limit ${many}`
      let many = limit ?? -1
      let found = yield* select(many)
      // An event can be a message or belong to an open family. Retired messages do not count towards the limit.
      if (table === "event") {
        let known = found.filter(knownEvent)
        while (limit !== undefined && known.length < limit && found.length === many) {
          many *= 2
          found = yield* select(many)
          known = found.filter(knownEvent)
        }
        found = limit === undefined || limit < 0 ? known : known.slice(0, limit)
      }
      return yield* Effect.forEach(found, (one) => Schema.decodeUnknownEffect(tables[table]!.row as unknown as Codec)(one))
    }).pipe(Effect.mapError(failed))

  const keys = new Map<string, ReadonlyArray<string>>()
  const keyOf = Effect.fnUntraced(function*(table: string) {
    const known = keys.get(table)
    if (known !== undefined) return known
    const found = yield* sql<{ name: string }>`select name from pragma_table_info(${table}) where pk > 0`
    const key = found.map(({ name }) => name)
    keys.set(table, key)
    return key
  })

  const changed = Effect.map(sql<{ count: number }>`select changes() as count`, ([one]) => one?.count ?? 0)

  return {
    /** For a value that a statement of this folder writes by itself. */
    encodeAll,
    reads: {
      rows,
      row: (table: string, where: Values, choose: Choose = {}) =>
        Effect.map(rows(table, where, { ...choose, limit: 1 }), ([first]) => first)
    },
    writes: {
      insert: (table: string, row: object) =>
        Effect.gen(function*() {
          yield* sql`insert into ${sql(table)} ${sql.insert(yield* encodeRow(table, row))}`
        }).pipe(Effect.mapError(failed)),
      put: (table: string, row: object) =>
        Effect.gen(function*() {
          const encoded = yield* encodeRow(table, row)
          if (table === oneRow) yield* sql`delete from ${sql(table)}`
          const key = yield* keyOf(table)
          // `replace` would also take away the row of another key that has the same port
          const values = Object.keys(encoded).filter((column) => !key.includes(column))
            .map((column) => sql`${sql(column)} = excluded.${sql(column)}`)
          yield* sql`insert into ${sql(table)} ${sql.insert(encoded)} on conflict (${sql.csv(key.map((column) => sql`${sql(column)}`))}) do ${
            values.length === 0 ? sql.literal("nothing") : sql`update set ${sql.csv(values)}`
          }`
        }).pipe(Effect.mapError(failed)),
      update: (table: string, where: Values, values: object) =>
        Effect.gen(function*() {
          const encoded = yield* encodeAll(table, values)
          const its = yield* condition(table, where)
          if (Object.keys(encoded).length === 0) return 0
          yield* sql`update ${sql(table)} set ${sql.update(encoded)} where ${its}`
          return yield* changed
        }).pipe(Effect.mapError(failed)),
      remove: (table: string, where: Values) =>
        Effect.gen(function*() {
          yield* sql`delete from ${sql(table)} where ${yield* condition(table, where)}`
          return yield* changed
        }).pipe(Effect.mapError(failed))
    }
  }
}
