import type { CheckResultRow } from "../../schema/tables/index.ts"
import type { ChecksNow } from "../../services/stages.ts"

/**
 * How the checks of one tree stand, from its attempts in their order. One failure is not the end, because the command runs
 * once more by itself, and it does not take away a pass that was there. When that second run was cut, it is `none` or what
 * was before it, so the supervisor starts it again.
 */
export const checksNow = (attempts: ReadonlyArray<Pick<CheckResultRow, "state">>): ChecksNow => {
  const ended = attempts.map(({ state }) => state).filter((state) => state === "passed" || state === "failed")
  if (ended.at(-1) === "failed" && ended.at(-2) === "failed") return "failed"
  if (ended.at(-1) === "passed" || ended.at(-2) === "passed") return "passed"
  return attempts.at(-1)?.state === "running" ? "running" : "none"
}
