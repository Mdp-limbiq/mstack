import { Count, Day, TeamRole, Uuid } from "../ids.ts"
import { storedRoles } from "./session.ts"
import { table } from "./table.ts"

/**
 * The times that dsh gives of a session, for the digest. dsh gives the ones of all of it, so a row has all of it until the
 * end of that day, and what is of the day is the difference with its row before.
 */
export const sessionTimeTable = table(
  "session_time",
  {
    session: Uuid,
    day: Day,
    role: TeamRole,
    llm_ms: Count,
    tool_ms: Count,
    ttft_ms: Count,
    ttft_steps: Count
  },
  `create table session_time (
    session text not null,
    day text not null,
    role text not null check (role in (${storedRoles})),
    llm_ms integer not null,
    tool_ms integer not null,
    ttft_ms integer not null,
    ttft_steps integer not null,
    primary key (session, day)
  ) strict`
)
export type SessionTimeRow = typeof sessionTimeTable.row.Type
