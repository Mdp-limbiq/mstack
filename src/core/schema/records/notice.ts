import { Schema } from "effect"
import { Text } from "../ids.ts"
import { base, oneOfMany, recordKind } from "./record.ts"

export const NoticeKind = Schema.Literals(["milestone", "stopped", "spending", "notice"])
export type NoticeKind = typeof NoticeKind.Type

export const Notice = Schema.Struct({
  ...base,
  kind: NoticeKind,
  /** Only on one that came from the old system and that somebody took back. */
  state: Schema.optionalKey(Schema.Literal("withdrawn")),
  /** What shows it. */
  evidence: Schema.optionalKey(Schema.NullOr(Schema.Array(Text)))
})
export type Notice = typeof Notice.Type

export const noticeRecord = recordKind({
  kind: "notice",
  path: oneOfMany("notices"),
  form: "markdown",
  header: Notice,
  headings: [],
  rules: []
})
