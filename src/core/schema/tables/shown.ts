import { Sha256, Text, Time } from "../ids.ts"
import { table } from "./table.ts"

/** What the owner has seen. `item` is `<kind>/<id>`. */
export const shownTable = table(
  "shown",
  { item: Text, text_hash: Sha256, at: Time },
  `create table shown (
    item text not null,
    text_hash text not null,
    at text not null,
    primary key (item, text_hash)
  ) strict`
)
export type ShownRow = typeof shownTable.row.Type
