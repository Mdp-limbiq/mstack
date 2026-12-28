import type { Place } from "../../core/program/place.ts"
import type { Accounts, Credentials } from "../../core/services/accounts.ts"
import type { Admission } from "../../core/services/admission.ts"
import type { Bus } from "../../core/services/bus.ts"
import type { CallLog } from "../../core/services/call-log.ts"
import type { Duties } from "../../core/services/duties.ts"
import type { Guidance } from "../../core/services/guidance.ts"
import type { Goals, Jobs, Schedules, Sessions } from "../../core/services/host.ts"
import type { Files, Git, Locks, Processes } from "../../core/services/platform.ts"
import type { Records } from "../../core/services/records.ts"
import type { Stages } from "../../core/services/stages.ts"
import type { MachineStore, Store } from "../../core/services/store.ts"
import type { Checks, Sandbox, Tree } from "../../core/services/tree.ts"
import type { Workspaces } from "../../core/services/workspaces.ts"
import type { Dsh } from "../roles/dsh.ts"
import type { Programs } from "../roles/programs.ts"
import type { AtWork } from "./at-work.ts"
import type { Finish } from "./finish.ts"

/** What dsh, the system and the profile give, before anything of mstack. */
export type Ground = Dsh | Sandbox | Place | Processes | Git | Files | Locks

/** What the pieces of `src/core` and `src/bus` give over it. */
export type Parts = Store | MachineStore | Records | Bus | Tree | Checks | Workspaces | Stages | Guidance | Duties | Admission | Accounts | Credentials | CallLog

/** All that a fiber, a job or a tool may ask for. */
export type Host = Ground | Parts | Programs | Sessions | Jobs | Goals | Schedules | AtWork | Finish
