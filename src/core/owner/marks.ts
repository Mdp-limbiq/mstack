import { printBody } from "../schema/body.ts"
import { printYaml } from "../schema/codec.ts"
import { canonical, sha256 } from "../schema/hash.ts"
import type { Sha256 } from "../schema/ids.ts"
import type { Decision } from "../schema/records/decision.ts"
import type { Notice } from "../schema/records/notice.ts"
import type { Product } from "../schema/records/product.ts"
import type { ProductAsk } from "../schema/records/product-ask.ts"
import type { RequestLimit } from "../schema/records/request.ts"
import type { Request } from "../schema/records/request.ts"
import { under } from "../schema/records/record.ts"
import type { RecordOf } from "../schema/records/record.ts"

// The hash of what the owner reads of a record. It is of the content and not of the sentences around it, so another
// version of mstack shows nothing twice. A product sheet also binds the mark to the particular draft.

const read = (value: unknown): Sha256 => sha256(canonical(value))
const body = (record: RecordOf<unknown>) => ({
  before: record.before.trim(),
  sections: record.sections.map(({ heading, text }) => [heading.trim(), text.trim()])
})

export const decisionHash = (record: RecordOf<Decision>): Sha256 => read({ ...body(record), options: record.header.options })

export const noticeHash = (record: RecordOf<Notice>): Sha256 =>
  read({ ...body(record), kind: record.header.kind, evidence: record.header.evidence ?? null })

/** Of the text and the limit that the owner confirms, and of their words when they asked for the product role. */
export const requestHash = (text: string, limit: RequestLimit | null, product?: string | null): Sha256 =>
  read({ text: text.trim(), limit, ...(product == null ? {} : { product }) })

/** Of another limit for a request that goes on. It has the one that it replaces, so an old hash never puts one back. */
export const limitHash = (text: string, limit: RequestLimit | null, inPlaceOf: RequestLimit | null): Sha256 =>
  read({ text: text.trim(), limit, inPlaceOf })

/** What there is to confirm in a request, or undefined when there is nothing. */
export const toConfirm = (record: RecordOf<Request>): Sha256 | undefined => {
  const { limit, limit_draft, product_asked, state } = record.header
  const text = under(record, "Pedido")
  if (state === "draft") return requestHash(text, limit, product_asked)
  return limit_draft === null ? undefined : limitHash(text, limit_draft, limit)
}

/** Of a finished request: what was asked and what shows that it is done. */
export const doneHash = (record: RecordOf<Request>): Sha256 => read({ text: under(record, "Pedido"), evidence: record.header.evidence })

/** A 2.0.3 draft can have all its content in the header. Show that part as text too. */
export const sheetText = (record: RecordOf<Product>): string => {
  const { format, rev, state, ask, closed, round, ...details } = record.header
  return round === undefined ? printBody(record) : printYaml(details) + printBody(record)
}

/** Every new draft must be shown, even if only whitespace changed or the same text came back. */
export const sheetHash = (record: RecordOf<Product>): Sha256 => read({ header: record.header, text: sheetText(record) })

/** Of a trial, what the role says of it. */
export const trialHash = (record: RecordOf<ProductAsk>): Sha256 => read(body(record))

/** The part of a hash that a person or an agent copies. */
export const shortHash = (hash: Sha256): string => hash.slice(0, 16)

/** The first four are records, and the next five messages. `refused` is of a command that a server refused. */
export type MarkKind = "decision" | "product" | "request" | "notice" | "duty" | "reply" | "question" | "happened" | "pending" | "refused"

/** `<kind>/<id>`, as `shown` has it. */
export const itemOf = (kind: MarkKind, id: string): string => `${kind}/${id}`
export const markOf = (kind: MarkKind, id: string, hash: Sha256): string => `${itemOf(kind, id)}@${shortHash(hash)}`

export const readMark = (mark: string) => {
  const [, kind, id, hash] = /^([a-z]+)\/([^@\s]+)@([0-9a-f]{16})$/.exec(mark) ?? []
  return kind === undefined || id === undefined || hash === undefined ? undefined : { kind, id, hash }
}
