import type { DatedId, Day } from "../schema/ids.ts"
import type { NewCondition, TargetCondition } from "../schema/records/architecture-target.ts"
import type { StageId } from "../schema/records/architecture-stage.ts"
import type { KeptRecord, NewRecord, ValueOf } from "../services/records.ts"
import { Slug } from "../schema/ids.ts"
import type { Handed } from "./handed.ts"

// `architecture/target.md` after an architecture is decided. A target writes the whole file, and the other two only add to it.

const inLine = (text: string) => text.trim().replace(/\s+/g, " ")
export const isSame = (a: NewCondition, b: NewCondition) => inLine(a.says) === inLine(b.says) && a.source.trim() === b.source.trim()

/** The same one, that affects this too. Itself, when it affected all of it already. */
export const alsoAffects = <A extends NewCondition>(one: A, affects: NewCondition["affects"]): A =>
  affects.every((its) => one.affects.includes(its)) ? one : { ...one, affects: [...new Set([...one.affects, ...affects])] }

/** The ones that were not there get the next ids: `c1`, `c2`… One that was there may affect more. */
const withNew = (had: ReadonlyArray<TargetCondition>, found: ReadonlyArray<NewCondition>, day: Day): ReadonlyArray<TargetCondition> => {
  const all = [...had]
  let last = Math.max(0, ...had.map(({ id }) => Number(/^c(\d+)$/.exec(id)?.[1] ?? 0)))
  for (const one of found) {
    const at = all.findIndex((other) => isSame(one, other))
    if (at >= 0) {
      all[at] = alsoAffects(all[at]!, one.affects)
      continue
    }
    last += 1
    all.push({ id: Slug.make(`c${last}`), says: one.says, source: one.source, affects: one.affects, at: day })
  }
  return all
}

export interface TargetAfter {
  readonly record: NewRecord
  /** The architecture that this one takes the place of. */
  readonly ends: DatedId | undefined
}

/** `enters`: the conditions that this decision brings. `starts`: the first stage, that is the current one from now on. */
export const targetAfter = (
  { id, proposed, target }: Handed,
  { day, enters, starts }: { readonly day: Day; readonly enters: ReadonlyArray<NewCondition>; readonly starts: StageId | undefined }
): TargetAfter | undefined => {
  const isTarget = proposed?.kind === "target"
  const from: ValueOf<"architecture-target"> | undefined = isTarget ? proposed.value : target?.value
  if (from === undefined) return undefined
  const had = target?.value.header.conditions
  const its = isTarget ? from.header.conditions : []
  // The register only grows: one that the text of a new target left out stays
  const conditions = withNew(had ?? its, [...its, ...enters], day)
  if (!isTarget && starts === undefined && conditions.length === had?.length && conditions.every((one, at) => one === had[at])) return undefined
  return {
    record: {
      kind: "architecture-target",
      id: "",
      rev: target?.value.header.rev ?? 0,
      value: { ...from, header: { ...from.header, conditions, ...(starts === undefined ? {} : { stage: starts }) } }
    },
    ends: isTarget ? target?.value.header.from : undefined
  }
}

/** The conditions of the architectures that hold. */
export const conditionsOf = (all: ReadonlyArray<KeptRecord<"architecture">>): ReadonlyArray<NewCondition> =>
  all.filter(({ value: { header: { state } } }) => state === "decided").flatMap(({ value: { header: { conditions } } }) => conditions)
