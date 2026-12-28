import { Text, Time } from "../ids.ts"
import { Salt } from "../telemetry.ts"
import { table } from "./table.ts"

/** For the hash of each project in the digest. No program prints it, and it never leaves this computer. */
export const saltTable = table(
  "salt",
  { name: Text, value: Salt, at: Time },
  `create table salt (
    name text primary key not null,
    value text not null,
    at text not null
  ) strict`
)
export type SaltRow = typeof saltTable.row.Type
