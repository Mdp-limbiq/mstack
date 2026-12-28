import { PriorityClass } from "../duties.ts"
import { ProjectName, Time } from "../ids.ts"
import { SlotPurpose } from "./slot.ts"
import { table, words } from "./table.ts"

/** Who asks for a place. Without it a project that frees one would take it again before another one looks. */
export const waitingTable = table(
  "waiting",
  { project: ProjectName, purpose: SlotPurpose, class: PriorityClass, since: Time },
  `create table waiting (
    project text not null,
    purpose text not null check (purpose in (${words(SlotPurpose)})),
    class integer not null,
    since text not null,
    primary key (project, purpose)
  ) strict`
)
export type WaitingRow = typeof waitingTable.row.Type
