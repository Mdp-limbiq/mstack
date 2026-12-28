import { Effect } from "effect"
import { parseAddress } from "../schema/address.ts"
import type { AddressParts } from "../schema/address.ts"
import type { DatedId } from "../schema/ids.ts"
import type { Architecture } from "../schema/records/architecture.ts"
import type { UsageRow } from "../schema/tables/index.ts"
import { Records } from "../services/records.ts"
import { Store } from "../services/store.ts"
import { sumOf } from "../telemetry/lines.ts"

// What each architecture used. A row of `usage` has its session, the session has its address,
// and the address says the architecture. A researcher is of the one whose architect asked for it.

export interface ArchitectureUse {
  readonly id: DatedId
  /** Null when its record cannot be read. */
  readonly header: Architecture | null
  readonly usage: ReadonlyArray<UsageRow>
}

/** The architectures that used something of these rows, by id. Each row is of one of them, or of none. */
export const usedByArchitectures = Effect.fnUntraced(function*(usage: ReadonlyArray<UsageRow>) {
  const parts = new Map((yield* (yield* Store).rows("session")).map(({ address, id }) => [id, parseAddress(address)]))
  const its = usage.flatMap((row) => {
    const at = parts.get(row.session)
    return at !== undefined && ("architecture" in at || at.role === "researcher") ? [{ at, row }] : []
  })
  if (its.length === 0) return []

  const records = yield* Records
  const askers = new Map((yield* records.list("research")).map(({ id, value }) => [id, parseAddress(value.header.asked_by)]))
  const architectureOf = (at: AddressParts): DatedId | undefined => {
    const who = at.role === "researcher" ? askers.get(at.research) : at
    return who !== undefined && "architecture" in who ? who.architecture : undefined
  }
  const headers = new Map((yield* records.list("architecture")).map(({ id, value }) => [id, value.header]))
  return [...Map.groupBy(its, ({ at }) => architectureOf(at))]
    .flatMap(([id, all]): ReadonlyArray<ArchitectureUse> => id === undefined ? [] : [{ id, header: headers.get(id) ?? null, usage: all.map(({ row }) => row) }])
    .toSorted((a, b) => (a.id < b.id ? -1 : 1))
})

export const sessionsIn = (usage: ReadonlyArray<UsageRow>): number => new Set(usage.map(({ session }) => session)).size

/** One line for each architecture. `cost` is the count of `account report`, that knows the prices. */
export const byArchitecture = Effect.fnUntraced(function*(usage: ReadonlyArray<UsageRow>, cost: (rows: ReadonlyArray<UsageRow>) => number | null) {
  return (yield* usedByArchitectures(usage)).map(({ header, id, usage: its }) => ({
    role: null,
    model: null,
    architecture: id,
    architecture_kind: header?.kind ?? null,
    level: header?.level ?? null,
    sessions: sessionsIn(its),
    tokens_in: sumOf(its, ({ tokens_in }) => tokens_in),
    tokens_cached: sumOf(its, ({ tokens_cached }) => tokens_cached),
    tokens_written: sumOf(its, ({ tokens_written }) => tokens_written),
    tokens_out: sumOf(its, ({ tokens_out }) => tokens_out),
    searches: sumOf(its, ({ searches }) => searches),
    usd: cost(its)
  }))
})
