import { Sender } from "../address.ts"
import { ChangeName, Commit, Time } from "../ids.ts"
import { table } from "./table.ts"

export const approvalTable = table(
  "approval",
  { change: ChangeName, commit: Commit, by: Sender, at: Time },
  `create table approval (
    change text not null,
    "commit" text not null,
    "by" text not null,
    at text not null,
    primary key (change, "commit")
  ) strict`
)
export type ApprovalRow = typeof approvalTable.row.Type
