import { Schema } from "effect"
import { ChangeName, DatedId, ItemId, RoundId, Slug } from "../schema/ids.ts"
import { StageId } from "../schema/records/architecture-stage.ts"
import { recordKinds } from "../schema/records/index.ts"
import type { RecordKindName } from "../schema/records/index.ts"
import type { RecordKind } from "../schema/records/record.ts"

export const kindNames = Object.keys(recordKinds) as ReadonlyArray<RecordKindName>

/** Whichever it is, for who gets its name as data. */
export const anyKind = (kind: RecordKindName): RecordKind => recordKinds[kind] as unknown as RecordKind

/** The names of the files of each kind. A kind that is not here has one file, and its id is empty. */
const ids = {
  backlog: ItemId,
  change: ChangeName,
  request: DatedId,
  decision: DatedId,
  notice: DatedId,
  pending: DatedId,
  architecture: DatedId,
  "architecture-stage": StageId,
  "architecture-point": Slug,
  research: DatedId,
  note: Schema.String.pipe(Schema.check(Schema.isPattern(/^[a-z0-9-]+(?:\/[a-z0-9-]+)*$/))),
  runbook: Slug,
  release: DatedId,
  "product-ask": DatedId,
  "product-round": RoundId
} as const satisfies Partial<Record<RecordKindName, Schema.Codec<string, string>>>

export const hasMany = (kind: RecordKindName): kind is keyof typeof ids => kind in ids

/** What is wrong with an id, or nothing. */
export const wrongId = (kind: RecordKindName, id: string): string | undefined => {
  if (!hasMany(kind)) return id === "" ? undefined : `there is only one \`${kind}\`, and it takes no id`
  if (id === "") return `say which \`${kind}\`: its id is missing`
  return Schema.is(ids[kind])(id) ? undefined : `\`${id}\` is not an id of \`${kind}\``
}

/** The id of the record of that kind that a path is, or undefined when it is not one. */
export const idAt = (kind: RecordKindName, path: string): string | undefined => {
  const [start = "", end] = recordKinds[kind].path("*").split("*")
  if (end === undefined) return path === start ? "" : undefined
  if (!path.startsWith(start) || !path.endsWith(end)) return undefined
  const id = path.slice(start.length, path.length - end.length)
  return id === "" || (kind !== "note" && id.includes("/")) ? undefined : id
}
