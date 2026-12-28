import { Result } from "effect"
import { decodeWith, encodeWith, headerOrder, parseHeaderYaml, parseMarkdown, printMarkdown, printYaml } from "../codec.ts"
import { Refused } from "../errors.ts"
import type { Day } from "../ids.ts"
import { refusals } from "../rule.ts"
import { refuseSecrets } from "../secrets.ts"
import { backlogRecord } from "./backlog.ts"
import { changeRecord } from "./change.ts"
import { decisionRecord } from "./decision.ts"
import { architectureRecord } from "./architecture.ts"
import { architecturePointRecord } from "./architecture-point.ts"
import { architectureStageRecord } from "./architecture-stage.ts"
import { architectureTargetRecord } from "./architecture-target.ts"
import { costsRecord, infrastructureStateRecord, noteRecord, productRoundRecord, runbookRecord, systemRecord } from "./documents.ts"
import { credentialsRecord, refuseValue } from "./credentials.ts"
import { milestonesRecord } from "./milestones.ts"
import { noticeRecord } from "./notice.ts"
import { pendingRecord } from "./pending.ts"
import { productAskRecord } from "./product-ask.ts"
import { productRecord } from "./product.ts"
import { projectRecord } from "./project.ts"
import { headingsPresent, notRecordedOnlyFromV1 } from "./record.ts"
import type { Header, RecordKind, RecordOf } from "./record.ts"
import { releaseRecord } from "./release.ts"
import { requestRecord } from "./request.ts"
import { researchRecord } from "./research.ts"
import { rulesRecord } from "./rules-yaml.ts"

/** Every kind of record, by the name that `record get|list|put` takes. */
export const recordKinds = {
  project: projectRecord,
  milestones: milestonesRecord,
  backlog: backlogRecord,
  change: changeRecord,
  request: requestRecord,
  decision: decisionRecord,
  notice: noticeRecord,
  pending: pendingRecord,
  architecture: architectureRecord,
  "architecture-target": architectureTargetRecord,
  "architecture-stage": architectureStageRecord,
  "architecture-point": architecturePointRecord,
  research: researchRecord,
  rules: rulesRecord,
  runbook: runbookRecord,
  system: systemRecord,
  costs: costsRecord,
  note: noteRecord,
  credentials: credentialsRecord,
  "infrastructure-state": infrastructureStateRecord,
  release: releaseRecord,
  product: productRecord,
  "product-ask": productAskRecord,
  "product-round": productRoundRecord
} as const
export type RecordKinds = typeof recordKinds
export type RecordKindName = keyof RecordKinds

interface HeaderParts {
  readonly known: unknown
  readonly more: Readonly<Record<string, unknown>> & { readonly [headerOrder]?: ReadonlyArray<string> }
}

/** Only the first level is open. Nested fields still go through the strict codec. */
export const splitHeader = ({ kind, header }: Pick<RecordKind, "kind" | "header">, value: unknown): HeaderParts => {
  if (kind === "credentials" || kind === "release" || value === null || typeof value !== "object" || Array.isArray(value)) {
    return { known: value, more: {} }
  }
  const entries = Object.entries(value)
  const order = headerOrder in value && Array.isArray(value[headerOrder]) ? value[headerOrder] as string[] : undefined
  return {
    known: Object.fromEntries(entries.filter(([key]) => Object.hasOwn(header.fields, key))),
    more: {
      ...Object.fromEntries(entries.filter(([key]) => !Object.hasOwn(header.fields, key))),
      ...(order === undefined ? {} : { [headerOrder]: order })
    }
  }
}

/** The text of a record to its value. It asks for the form and nothing else, so an old one can always be read. */
export const readRecord = <S extends Header>(kind: RecordKind<S>, text: string): Result.Result<RecordOf<S["Type"]>, Refused> => {
  const parsed = kind.form === "markdown" ? parseMarkdown(text) : Result.map(parseHeaderYaml(text), (header) => ({ header, before: "", sections: [] }))
  return Result.flatMap(parsed, ({ header, before, sections }) => {
    if (kind.kind === "release" && header !== null && typeof header === "object") {
      for (const old of ["code", "code_sha256", "touch", "fingerprint", "nonce", "signature"]) delete (header as Record<string, unknown>)[old]
    }
    const { known, more } = splitHeader(kind, header)
    return Result.map(decodeWith(kind.header, "record-schema")(known), (decoded) => ({ header: { ...decoded, ...more }, before, sections }))
  })
}

export const printRecord = <S extends Header>(kind: RecordKind<S>, record: RecordOf<S["Type"]>): Result.Result<string, Refused> => {
  const { known, more } = splitHeader(kind, record.header)
  return Result.flatMap(encodeWith(kind.header, "record-schema")(known as S["Type"]), (encoded) => {
    const header = new Map<string, unknown>(Object.entries(encoded))
    for (const key of more[headerOrder] ?? []) if (Object.hasOwn(more, key)) header.set(key, more[key])
    for (const [key, value] of Object.entries(more)) header.set(key, value)
    if (kind.form === "markdown") return printMarkdown({ header, before: record.before, sections: record.sections })
    return record.before === "" && record.sections.length === 0
      ? Result.succeed(printYaml(header))
      : Result.fail(new Refused({ rule: "record-form", says: `the record \`${kind.kind}\` is only YAML and this one has a body`, satisfy: "Take the body out" }))
  })
}

/** Every rule about the content of one record that it breaks. */
export const checkRecord = <S extends Header>(kind: RecordKind<S>, record: RecordOf<S["Type"]>, today: Day): ReadonlyArray<Refused> => [
  ...refusals([notRecordedOnlyFromV1(kind.kind), headingsPresent(kind.headings)], record, today),
  ...refusals(kind.rules, record, today)
]

/** The inventory of credentials has a rule of its own for it, that also asks for a field with no place there. */
export const refuseSecretOf = ({ kind }: Pick<RecordKind, "kind">, text: string): Refused | undefined =>
  kind === credentialsRecord.kind ? refuseValue(text) : refuseSecrets(text)

/**
 * What a write asks of a text: no secret, the form, the schema and the rules. The secrets go first, so that no other
 * refusal can repeat one.
 */
export const acceptRecord = <S extends Header>(
  kind: RecordKind<S>,
  text: string,
  today: Day
): Result.Result<RecordOf<S["Type"]>, readonly [Refused, ...Array<Refused>]> => {
  const secret = refuseSecretOf(kind, text)
  if (secret !== undefined) return Result.fail([secret])
  return readRecord(kind, text).pipe(
    Result.mapError((refused): readonly [Refused, ...Array<Refused>] => [refused]),
    Result.flatMap((record) => {
      const [first, ...rest] = checkRecord(kind, record, today)
      return first === undefined ? Result.succeed(record) : Result.fail([first, ...rest] as const)
    })
  )
}

export * from "./backlog.ts"
export * from "./bill.ts"
export * from "./brought.ts"
export * from "./change.ts"
export * from "./decision.ts"
export * from "./architecture.ts"
export * from "./architecture-point.ts"
export * from "./architecture-stage.ts"
export * from "./architecture-target.ts"
export * from "./credentials.ts"
export * from "./documents.ts"
export * from "./logs.ts"
export * from "./measure.ts"
export * from "./milestones.ts"
export * from "./mstack-yaml.ts"
export * from "./notice.ts"
export { ProductAsk, ProductAskState, ProductFor } from "./product-ask.ts"
export * from "./product.ts"
export * from "./project.ts"
export * from "./provider-notice.ts"
export type { RecordKind, RecordOf } from "./record.ts"
export * from "./release.ts"
export * from "./request.ts"
export * from "./research.ts"
export * from "./review.ts"
export type { RowsFile } from "./rows.ts"
export * from "./rules-yaml.ts"
