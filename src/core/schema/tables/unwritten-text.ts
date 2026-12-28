import { Schema } from "effect"
import { Sha256 } from "../ids.ts"
import { table } from "./table.ts"

/**
 * The text of a message, from the commit that sends it until its file is written, so that the row and its text are never
 * without each other. Almost always empty. Only src/core/state reads it: the others call `readText`.
 */
export const unwrittenTextTable = table(
  "unwritten_text",
  { sha256: Sha256, text: Schema.String },
  `create table unwritten_text (
    sha256 text primary key not null,
    text text not null
  ) strict`
)
export type UnwrittenTextRow = typeof unwrittenTextTable.row.Type
