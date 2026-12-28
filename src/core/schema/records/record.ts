import { Predicate, Schema, SchemaGetter } from "effect"
import { sectionOf } from "../body.ts"
import type { Body } from "../body.ts"
import { Format, Positive } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { findSecrets } from "../secrets.ts"

/** What every header has. `rev` grows by one with each write, and a write names the one that it read. */
export const base = {
  format: Format,
  rev: Positive,
  origin: Schema.optionalKey(Schema.Literal("v1"))
}

/** Accept this key in older files without keeping it. */
export const retiredField = Schema.optionalKey(Schema.Json).pipe(Schema.decodeTo(Schema.optionalKey(Schema.Never), {
  decode: SchemaGetter.omit(),
  encode: SchemaGetter.omit()
}))

/** What setup can name before decoding drops the settings. Never show a value or a secret in a role name. */
export const retiredKeys = (file: "mstack.yaml" | "project.yaml", raw: unknown): ReadonlyArray<string> => {
  if (!Predicate.isObject(raw)) return []
  if (file === "mstack.yaml") return Predicate.hasProperty(raw.checks, "slots") ? ["checks.slots"] : []
  const keys = Predicate.hasProperty(raw.limits, "review_rounds") ? ["limits.review_rounds"] : []
  if (!Predicate.isObject(raw.roles)) return keys
  for (const [role, row] of Object.entries(raw.roles)) {
    if (Predicate.hasProperty(row, "after_two_failures") && findSecrets(role).length === 0) keys.push(`roles.${role}.after_two_failures`)
  }
  return keys
}

interface AnyHeader {
  readonly origin?: "v1"
}

export type Header = Schema.Codec<AnyHeader, object> & { readonly fields: object }

/** One record: its header, and its body when it is Markdown. A file of only YAML has an empty body. */
export interface RecordOf<H> extends Body {
  readonly header: H
}

export interface RecordKind<S extends Header = Header> {
  readonly kind: string
  /** From the root of the branch of records. `id` is the name of the file, when there is more than one. */
  readonly path: (id: string) => string
  readonly form: "yaml" | "markdown"
  readonly header: S
  /** Each of these is addressed by name. A record that came from the old system is not held to them. */
  readonly headings: ReadonlyArray<string>
  readonly rules: ReadonlyArray<Rule<RecordOf<S["Type"]>>>
}

export const recordKind = <S extends Header>(kind: RecordKind<S>): RecordKind<S> => kind

/** A project has one of these, so it has no id. */
export const only = (path: string) => () => path
export const oneOfMany = (folder: string) => (id: string) => `${folder}/${id}.md`

export const fromOldSystem = (record: RecordOf<AnyHeader>) => record.header.origin === "v1"

/** The text under a heading, or an empty one. */
export const under = (body: Body, heading: string) => sectionOf(body, heading) ?? ""

export const wordsIn = (text: string) => text.split(/\s+/).filter((word) => word !== "").length

const isNotRecorded = (value: unknown): boolean =>
  value === "not recorded" ||
  (Array.isArray(value) ? value.some(isNotRecorded) : value !== null && typeof value === "object" && Object.values(value).some(isNotRecorded))

/** Only the fields where the marker means missing data. Free text can quote it, even in an answer. */
const missingFromV1 = (kind: string, key: string, value: unknown): boolean => {
  switch (kind) {
    case "credentials":
    case "release":
      return isNotRecorded(value)
    case "backlog":
      return key === "request" && value === "not recorded"
    case "decision":
      if (key === "answer" && Predicate.isObject(value)) return value.key === "not recorded" || value.at === "not recorded"
      return ["kind", "asked_by", "options"].includes(key) && value === "not recorded"
    default:
      return false
  }
}

export const notRecordedOnlyFromV1 = (kind: string): Rule<RecordOf<AnyHeader>> => ({
  id: "record-not-recorded",
  satisfy: "Write the missing value. Only a record with `origin: v1` may use `not recorded` in its place",
  broken: (record) =>
    fromOldSystem(record)
      ? []
      : Object.entries(record.header).flatMap(([key, value]) => when(missingFromV1(kind, key, value), `\`${key}\` says "not recorded"`))
})

export const headingsPresent = (headings: ReadonlyArray<string>): Rule<RecordOf<AnyHeader>> => ({
  id: "record-headings",
  satisfy: `The headings are: ${headings.map((heading) => `## ${heading}`).join(", ")}`,
  broken: (record) =>
    fromOldSystem(record)
      ? []
      : headings.flatMap((heading) => {
          const times = record.sections.filter((section) => section.heading.trim() === heading).length
          return when(times !== 1, times === 0 ? `the heading "${heading}" is missing` : `the heading "${heading}" is there ${times} times`)
        })
})
