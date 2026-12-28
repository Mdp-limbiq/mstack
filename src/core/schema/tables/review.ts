import { Schema } from "effect"
import { Positive, Sha256, Slug, Text, Time, Uuid } from "../ids.ts"
import { ReviewScope } from "../records/review.ts"
import { ReadingMode } from "../address.ts"
import { table, words } from "./table.ts"

export const ReviewSubjectKind = Schema.Literals(["change", "architecture"])
export type ReviewSubjectKind = typeof ReviewSubjectKind.Type
export const ReviewState = Schema.Literals(["running", "passed", "failed", "stopped"])
export type ReviewState = typeof ReviewState.Type

export const reviewTable = table(
  "review",
  {
    id: Uuid,
    subject_kind: ReviewSubjectKind,
    /** The name of the change or of the architecture. */
    subject: Slug,
    submission: Schema.NullOr(Positive),
    architecture_rev: Schema.NullOr(Positive),
    /** How it reads an architecture, and the critical point that it attacks. Null for a change. */
    mode: Schema.NullOr(ReadingMode),
    point: Schema.NullOr(Slug),
    round: Positive,
    scope: ReviewScope,
    session: Uuid,
    state: ReviewState,
    /** A text of `keepText`: the YAML of a `ReviewText`. */
    text_path: Schema.NullOr(Text),
    text_sha256: Schema.NullOr(Sha256),
    at: Time
  },
  `create table review (
    id text primary key not null,
    subject_kind text not null check (subject_kind in (${words(ReviewSubjectKind)})),
    subject text not null,
    submission integer,
    architecture_rev integer,
    mode text check (mode in (${words(ReadingMode)})),
    point text,
    round integer not null,
    scope text not null check (scope in (${words(ReviewScope)})),
    session text not null,
    state text not null check (state in (${words(ReviewState)})),
    text_path text,
    text_sha256 text,
    at text not null,
    check ((subject_kind = 'change') = (submission is not null)),
    check ((subject_kind = 'architecture') = (architecture_rev is not null)),
    check ((subject_kind = 'architecture') = (mode is not null)),
    check ((mode is 'point') = (point is not null))
  ) strict`,
  `create index review_subject on review (subject_kind, subject)`
)
export type ReviewRow = typeof reviewTable.row.Type
