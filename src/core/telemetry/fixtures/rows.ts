import { Effect, Schema } from "effect"
import { randomUUID } from "node:crypto"
import { machineTables, projectTables } from "../../schema/tables/index.ts"
import { MachineStore, Store } from "../../services/store.ts"

// Rows of any table, made from its schema: a column that is new has a value here with no change.

type Fields = Readonly<Record<string, Schema.Top>>

/** In every text that a column can hold, as it is or with the form of a name. */
export const secret = "planted-secret"
export const day = "2026-12-22"
export const hour = `${day}T10:00:00.000Z`

/** The first ones say the most, so a column takes the freest text that its schema lets in. */
const candidates = (path: string): ReadonlyArray<unknown> => {
  const text = `sk-live ${secret} of ${path}`
  return [
    text,
    secret,
    `writer/${secret}`,
    `write:${secret}:writer/${secret}`,
    `change/${secret}`,
    `session.${secret}`,
    `${day}-${secret}`,
    `${secret.toUpperCase()}-1`,
    [text],
    { base: "a".repeat(40), files: [text] },
    hour,
    day,
    "2.0.0",
    "b-0001",
    "a".repeat(64),
    "a".repeat(40),
    randomUUID(),
    ["dist/check.mjs:3:120"],
    1,
    1030,
    true,
    []
  ]
}

const literalsIn = (schema: Schema.Top): ReadonlyArray<unknown> => {
  const { literals, members } = schema as { readonly literals?: ReadonlyArray<unknown>; readonly members?: ReadonlyArray<Schema.Top> }
  return literals ?? members?.flatMap(literalsIn) ?? []
}

export const filled = (fields: Fields, path = "/facturas"): Record<string, unknown> =>
  Object.fromEntries(Object.entries(fields).map(([name, schema]) => {
    const value = [...candidates(path), ...literalsIn(schema)].find((one) => Schema.is(schema)(one))
    if (value === undefined) throw new Error(`no value for the column ${name}`)
    return [name, value]
  }))

/** Rows of a table of the project. What is not said is filled. */
export const put = (table: keyof typeof projectTables, ...rows: ReadonlyArray<object>) =>
  Effect.flatMap(Store, (store) =>
    store.transaction((tx) =>
      Effect.forEach(rows, (row) => tx.insert(table, { ...filled(projectTables[table].row.fields), ...row } as never), { discard: true })))

/** The same, in the store of the computer. */
export const putInMachine = (table: keyof typeof machineTables, ...rows: ReadonlyArray<object>) =>
  Effect.flatMap(MachineStore, (store) =>
    store.transaction((tx) =>
      Effect.forEach(rows, (row) => tx.insert(table, { ...filled(machineTables[table].row.fields), ...row } as never), { discard: true })))
