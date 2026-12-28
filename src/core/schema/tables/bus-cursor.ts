import { Schema } from "effect"
import { Text } from "../ids.ts"
import { table } from "./table.ts"

/** One row: the board has one feed. The position is the board's own, and is only given back to it. */
export const busCursorTable = table(
  "bus_cursor",
  { generation: Text, position: Schema.Int },
  `create table bus_cursor (
    generation text primary key not null,
    position integer not null
  ) strict`,
  `create unique index bus_cursor_one on bus_cursor ((1))`
)
export type BusCursorRow = typeof busCursorTable.row.Type
