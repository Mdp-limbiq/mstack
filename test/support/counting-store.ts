import { statements } from "../../src/platform/sqlite.ts"
import type { Migration } from "../../src/platform/sqlite.ts"

/** A small store for the tests of `src/platform/sqlite.ts` and for the program that writes in it. */
export const countingStore: ReadonlyArray<Migration> = [
  {
    name: "counter",
    up: statements([
      "CREATE TABLE counter (total INTEGER NOT NULL) STRICT",
      "INSERT INTO counter VALUES (0)"
    ])
  },
  { name: "entry", up: statements(["CREATE TABLE entry (who TEXT NOT NULL, number INTEGER NOT NULL) STRICT"]) }
]
