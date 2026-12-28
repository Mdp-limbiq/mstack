import { Effect } from "effect"
import { refuseTemporary } from "../../../core/records/new-project/where.ts"
import { Unavailable } from "../../../core/schema/errors.ts"
import { Platform } from "../../../core/services/platform.ts"

/** Where the sandbox of a role would not hold, no role works: 06-agent-host.md. */
export const holdPlace = Effect.fnUntraced(function*(project: string) {
  yield* refuseTemporary(project)
  const platform = yield* Platform
  if (platform.system !== "linux") return
  // One that is installed may be closed by the system, and then dsh would start with a sandbox that mstack refuses
  const lack = yield* platform.sandbox
  if (lack === undefined) return
  return yield* new Unavailable({ needs: "bubblewrap", says: `without it nothing closes a folder to a role on Linux: ${lack.says}. Call this, and then this program again: ${lack.fix}` })
})
