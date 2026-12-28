import { Effect } from "effect"
import type { DatedId } from "../schema/ids.ts"
import type { StageId } from "../schema/records/architecture-stage.ts"
import { Records } from "../services/records.ts"
import type { NewRecord } from "../services/records.ts"
import type { Handed } from "./handed.ts"

export interface StageAfter {
  readonly record: NewRecord
  /** It is the first one of the project, so it is what runs from now on. */
  readonly starts: StageId | undefined
  readonly ends: DatedId | undefined
}

/** The file of a stage after its architecture is decided. Its `state` is of the program, whatever the text said. */
export const stageAfter = Effect.fnUntraced(function*({ proposed, record: { header: { stage } }, target }: Handed) {
  if (proposed?.kind !== "stage" || stage === null) return undefined
  const current = target?.value.header.stage ?? null
  const before = yield* (yield* Records).find("architecture-stage", stage)
  const { header } = proposed.value
  return {
    record: {
      kind: "architecture-stage",
      id: stage,
      rev: before?.value.header.rev ?? 0,
      value: { ...proposed.value, header: { ...header, state: current === null || current === stage ? "current" : "next" } }
    },
    starts: current === null ? stage : undefined,
    ends: before?.value.header.from
  } satisfies StageAfter
})
