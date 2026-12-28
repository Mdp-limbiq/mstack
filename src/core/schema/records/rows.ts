import type { Result } from "effect"
import type { Schema } from "effect"
import { printRow, printRows } from "../codec.ts"
import type { Refused } from "../errors.ts"
import { readRows } from "./logs.ts"

// The files of what came from production, one row for each thing. Only `infrastructure read` adds to them.

export interface RowsFile<A> {
  readonly path: string
  readonly read: (text: string) => Result.Result<ReadonlyArray<A>, Refused>
  /** The row of one, as the file has it. */
  readonly print: (one: A) => string
  readonly printAll: (all: ReadonlyArray<A>) => string
  /** The file with these at its end. One that is there already is not added again. */
  readonly with: (before: string | undefined, all: ReadonlyArray<A>) => string
}

export const rowsFile = <S extends Schema.Codec<unknown, unknown>, const C extends ReadonlyArray<string>>({ cells, columns, path, row }: {
  readonly path: string
  readonly columns: C
  readonly row: S
  readonly cells: (one: S["Type"]) => Readonly<Record<C[number], string>>
}): RowsFile<S["Type"]> => {
  const print = (one: S["Type"]) => printRow(columns, cells(one))
  return {
    path,
    read: readRows(row, columns),
    print,
    printAll: (all) => printRows(columns, all.map(cells)),
    with: (before, all) => {
      const text = before === undefined || before === "" ? printRows(columns, []) : before.endsWith("\n") ? before : `${before}\n`
      const had = new Set(text.split("\n"))
      return text + [...new Set(all.map(print))].filter((one) => !had.has(one.slice(0, -1))).join("")
    }
  }
}
