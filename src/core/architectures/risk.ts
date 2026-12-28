import { Effect, Schema } from "effect"
import { DatedId } from "../schema/ids.ts"
import type { ItemId } from "../schema/ids.ts"
import type { DecisionLogRow } from "../schema/records/logs.ts"
import { RequestRisk } from "../schema/records/request.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"

type Risk = typeof RequestRisk.Type
const datedId = Schema.is(DatedId)
const isRisk = Schema.is(RequestRisk)
const order: Readonly<Record<Risk, number>> = { Low: 0, Medium: 1, High: 2 }
const prefix = "Request risk: "
const legacy = /(?:^|\|)\s*(?:riesgo|risk):\s*(bajo|medio|alto|low|medium|high)(?:\s*\([^|\r\n]*\))?\s*(?=\||$)/i
const fromLegacy: Readonly<Record<string, Risk>> = { bajo: "Low", medio: "Medium", alto: "High", low: "Low", medium: "Medium", high: "High" }

export const riskOf = ({ must_hold }: { readonly must_hold: ReadonlyArray<string> }): Risk | undefined => {
  const [, risk, request] = /^Request risk: (\S+) \((?:request|decision-log\.tsv): (\S+)\)$/.exec(must_hold[0] ?? "") ?? []
  return isRisk(risk) && datedId(request) ? risk : undefined
}

export const withNoAssignedRisk = (conditions: ReadonlyArray<string>) => conditions.filter((line) => !line.startsWith(prefix))

/** Before the request had a risk field, the general CTO classified it in the log. Read it newest first. */
export const loggedRisk = (log: ReadonlyArray<DecisionLogRow>, id: string) => {
  for (const row of log) {
    if (row.subject !== id || row.actor !== "general-cto") continue
    const tag = /^risk=(\S+)(?:\s|$)/.exec(row.evidence)?.[1]
    const risk = isRisk(tag) ? tag : fromLegacy[legacy.exec(row.decision)?.[1]?.toLowerCase() ?? ""]
    if (risk !== undefined) return risk
  }
}

const newestFirst = Effect.gen(function*() {
  return (yield* (yield* Records).decisionLog).toReversed()
})

/** Only requests without a risk of their own need the general CTO's last classification. */
export const requestRisk = Effect.fnUntraced(function*({ id, value: { header } }: KeptRecord<"request">, log: typeof newestFirst = newestFirst) {
  return header.risk ?? loggedRisk(yield* log, id)
})

export const assignedRisk = Effect.fnUntraced(function*(items: ReadonlyArray<ItemId>, conditions: ReadonlyArray<string>) {
  const records = yield* Records
  const requests = new Set(yield* Effect.forEach(items, (item) => Effect.map(records.get("backlog", item), ({ value }) => value.header.request)))
  const linked = (yield* records.list("request")).filter(({ id }) => datedId(id) && requests.has(id))
  const log = yield* Effect.cached(newestFirst)
  let strongest: { readonly risk: Risk; readonly source: string } | undefined
  for (const request of linked) {
    const risk = yield* requestRisk(request, log)
    if (risk !== undefined && (strongest === undefined || order[risk] > order[strongest.risk])) {
      const { id, value: { header } } = request
      strongest = { risk, source: `${header.risk === undefined ? "decision-log.tsv" : "request"}: ${id}` }
    }
  }
  return [
    ...(strongest === undefined ? [] : [`${prefix}${strongest.risk} (${strongest.source})`]),
    ...withNoAssignedRisk(conditions)
  ]
})
