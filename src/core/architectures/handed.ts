import { Effect } from "effect"
import type { DatedId, Slug } from "../schema/ids.ts"
import type { Architecture } from "../schema/records/architecture.ts"
import type { RecordOf } from "../schema/records/record.ts"
import { Records } from "../services/records.ts"
import type { KeptRecord } from "../services/records.ts"
import { refuse } from "../stages/work/refuse.ts"
import { readProposed } from "./proposed.ts"
import type { Proposed } from "./proposed.ts"

/** An architecture when it is handed over or decided, with the files to publish together. */
export interface Handed {
  readonly id: DatedId
  /** As it will be written when it is handed over, and as it is when it is decided. */
  readonly record: RecordOf<Architecture>
  /** The ones of its `points`, in that order. */
  readonly points: ReadonlyArray<KeptRecord<"architecture-point">>
  /** `target.md` as it is now. */
  readonly target: KeptRecord<"architecture-target"> | undefined
  /** The target or the stage that it writes. */
  readonly proposed: Proposed | undefined
}

export const pointsNamed = Effect.fnUntraced(function*(names: ReadonlyArray<Slug>) {
  const records = yield* Records
  return yield* Effect.forEach(names, (name) => records.get("architecture-point", name))
})

export const handedOf = Effect.fnUntraced(function*(id: DatedId, record: RecordOf<Architecture>) {
  const points = yield* pointsNamed(record.header.points)
  for (const point of points) {
    if (point.value.header.from !== id) return yield* refuse("not-your-record", `${point.id} belongs to ${point.value.header.from}`, "Name only your own points")
  }
  const target = yield* (yield* Records).find("architecture-target")
  const proposed = yield* readProposed(id, record, target?.value.header.stage ?? null)
  if (proposed?.kind === "target" && proposed.rev !== (target?.value.header.rev ?? 0)) {
    return yield* refuse("other-rev", "The target has another revision", "Read it again and submit its current rev")
  }
  // Older stage files used a placeholder rev. For a new submission check the revision the architect supplied.
  if (proposed?.kind === "stage" && proposed.rev !== undefined && record.header.submitted !== undefined && record.header.stage !== null) {
    const stage = yield* (yield* Records).find("architecture-stage", record.header.stage)
    if (proposed.rev !== (stage?.value.header.rev ?? 0)) return yield* refuse("other-rev", "The stage has another revision", "Read it again and submit its current rev")
  }
  return { id, record, points, target, proposed } satisfies Handed
})
