import { Clock, Effect } from "effect"
import type { Caller } from "../program/caller.ts"
import { Refused } from "../schema/errors.ts"
import { DecisionLogRow, printDecisionLogRow } from "../schema/records/index.ts"
import { decodeWith } from "../schema/codec.ts"
import { Records } from "../services/records.ts"

const asked = ["subject", "decision", "why"] as const

/** `record log`: a decision of whoever calls. The other programs write their own rows. */
export const logDecision = Effect.fnUntraced(function*(
  given: { readonly subject: string; readonly decision: string; readonly why: string; readonly evidence?: string | undefined },
  caller: Caller
) {
  const empty = asked.filter((key) => given[key].trim() === "")
  if (empty.length > 0) {
    return yield* new Refused({ rule: "empty-field", says: `${empty.join(", ")} says nothing`, satisfy: "Write what was decided, about what, and why" })
  }
  const records = yield* Records
  const at = new Date(yield* Clock.currentTimeMillis).toISOString()
  const row = yield* Effect.fromResult(
    decodeWith(DecisionLogRow, "record-schema")({ at, actor: caller._tag === "Role" ? caller.address : "supervisor", ...given, evidence: given.evidence ?? "" })
  )
  // The answer of the first one did not arrive, and this is the same decision asked again
  const last = (yield* records.decisionLog).findLast(({ subject }) => subject === row.subject)
  if (last !== undefined && printDecisionLogRow({ ...last, at: row.at }) === printDecisionLogRow(row)) return { at: last.at, subject: last.subject }
  yield* records.write({ log: [row], message: `Log a decision about ${row.subject}`.split("\n")[0]!, by: row.actor })
  return { at, subject: row.subject }
})
