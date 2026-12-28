import { Schema } from "effect"

/** One table: the schema of a row, as SQLite gives and takes it, and the statements that create it. */
export interface Table<N extends string, F extends Schema.Struct.Fields> {
  readonly name: N
  readonly row: Schema.Struct<F>
  readonly sql: ReadonlyArray<string>
}

export const table = <const N extends string, const F extends Schema.Struct.Fields>(name: N, fields: F, ...sql: ReadonlyArray<string>): Table<N, F> => ({
  name,
  row: Schema.Struct(fields),
  sql
})

/** SQLite has no booleans: 0 and 1. */
export const YesNo = Schema.BooleanFromBit

/** A list or an object in one column of text. */
export const json = <S extends Schema.Constraint>(schema: S) => Schema.fromJsonString(schema)

/** The words of a column, for its `check`, taken from the schema so that they cannot differ. */
export const words = (schema: { readonly literals: ReadonlyArray<string | number | bigint | boolean> }) => schema.literals.map((word) => `'${word}'`).join(", ")
