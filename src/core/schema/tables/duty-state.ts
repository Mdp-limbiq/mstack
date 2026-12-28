import { Schema } from "effect"
import { Address } from "../address.ts"
import { DutyId, WaitsFor } from "../duties.ts"
import { Count, Sha256, Time } from "../ids.ts"
import { table, words } from "./table.ts"

// The unused wait stays in the CHECK for 2.0.3 stores.
const storedWaits = words(WaitsFor).replace("'check'", "'check', 'pieces'")

/** What cannot be computed about a duty: how many times it was tried, and who has it now. */
export const dutyStateTable = table(
  "duty_state",
  {
    duty: DutyId,
    revision: Sha256,
    since: Time,
    /** One more each time that it is given again after it passed up. `attempt` then goes back to 0. */
    given: Count,
    attempt: Count,
    waits_for: Schema.NullOr(WaitsFor),
    /** Written and taken away together with `waits_for`. Another reason starts it again, after the event of the first one. */
    waits_since: Schema.NullOr(Time),
    passed_to: Schema.NullOr(Address)
  },
  `create table duty_state (
    duty text not null,
    revision text not null,
    since text not null,
    given integer not null,
    attempt integer not null,
    waits_for text check (waits_for in (${storedWaits})),
    waits_since text check ((waits_since is null) = (waits_for is null)),
    passed_to text,
    primary key (duty, revision)
  ) strict`
)
export type DutyStateRow = typeof dutyStateTable.row.Type
