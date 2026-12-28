import { Text, Time } from "../ids.ts"
import { table } from "./table.ts"

/** The same table in the two stores. In a project: `supervisor`, `merge`, `records`. In the machine: waits, the notifier. */
export const leaseTable = table(
  "lease",
  { name: Text, holder: Text, expires_at: Time },
  `create table lease (
    name text primary key not null,
    holder text not null,
    expires_at text not null
  ) strict`
)
export type LeaseRow = typeof leaseTable.row.Type
