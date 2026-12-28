import { Effect } from "effect"
import { parseAddress } from "../schema/address.ts"
import type { Address } from "../schema/address.ts"
import type { DatedId } from "../schema/ids.ts"
import type { Point } from "../schema/records/architecture-point.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord, NewRecord, Removal, ValueOf } from "../services/records.ts"
import { refuse } from "../stages/work/refuse.ts"
import { decidedIds, textDecided } from "./decided.ts"
import { isOpen } from "./now.ts"

// What happens to the critical points with the architecture that works on them. Its `from` says whose it is.

type Kept = KeptRecord<"architecture-point">

const written = ({ id, value }: Kept, header: Partial<Point>, from: ValueOf<"architecture-point"> = value): NewRecord => ({
  kind: "architecture-point",
  id,
  rev: value.header.rev,
  value: { ...from, header: { ...from.header, ...header } }
})

/** The ones that an architecture works on, or worked on last. */
export const pointsFrom = Effect.fnUntraced(function*(id: DatedId) {
  return (yield* (yield* Records).list("architecture-point")).filter(({ value }) => value.header.from === id)
})

export interface PointsAfter {
  readonly records: ReadonlyArray<NewRecord>
  readonly removes: ReadonlyArray<Removal>
}

/**
 * As its last decision left it: the text and the marks of then, and the states that hold now. One that nobody ever decided is
 * taken out.
 */
const lastDecided = Effect.fnUntraced(function*(point: Kept, ids: ReadonlySet<string>) {
  const { header } = point.value
  if (header.decided === null) return undefined
  return written(point, { states: header.decided, decided: header.decided }, yield* textDecided(point, ids))
})

export const goBack = Effect.fnUntraced(function*(points: ReadonlyArray<Kept>) {
  if (points.length === 0) return { records: [], removes: [] } satisfies PointsAfter
  const decided = decidedIds(yield* (yield* Records).list("architecture"))
  const after = yield* Effect.forEach(points, (point) => Effect.map(lastDecided(point, decided), (record) => ({ point, record })))
  return {
    records: after.flatMap(({ record }) => record ?? []),
    removes: after.flatMap(({ point: { id, value }, record }) => (record === undefined ? [{ kind: "architecture-point" as const, id, rev: value.header.rev }] : []))
  } satisfies PointsAfter
})

/**
 * Who may write one with `record put`, and what is written of it that is not of the architect: whose it is, and the states
 * that hold. The architect of an ask writes it while it is its turn, and never one that another open architecture works on.
 */
export const heldOfPoint = Effect.fnUntraced(function*(address: Address, before: ValueOf<"architecture-point"> | undefined) {
  const parts = parseAddress(address)
  if (parts.role !== "architect") {
    return yield* refuse("not-your-record", `${address} does not write \`architecture-point\``, "The architect whose architecture works on it writes it. Tell it what you think, with `send`")
  }
  const mine = parts.architecture
  const own = yield* (yield* Records).find("architecture", mine)
  if (own === undefined || !isOpen(own)) {
    return yield* refuse("not-your-record", `\`${mine}\` ended`, "Ask for another architecture")
  }
  const from = before?.header.from
  if (from !== undefined && from !== mine) {
    const other = yield* (yield* Records).find("architecture", from)
    if (other !== undefined && isOpen(other)) {
      return yield* refuse("not-your-record", `the architecture \`${from}\` works on it`, `Tell who asked for yours, with \`send\`: it says which one goes first. ${other.value.header.asked_by} asked for the other`)
    }
  }
  return { from: mine, decided: before?.header.decided ?? null }
})
