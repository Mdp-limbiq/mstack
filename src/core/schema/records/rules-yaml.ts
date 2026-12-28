import { Schema } from "effect"
import { Day, Slug, Text } from "../ids.ts"
import { when } from "../rule.ts"
import type { Rule } from "../rule.ts"
import { base, only, recordKind } from "./record.ts"
import type { RecordOf } from "./record.ts"

export const ProjectRule = Schema.Struct({
  id: Slug,
  rule: Text,
  /** A file of the base that fails when it is broken, or the reviewer. Without one it is refused by its rule. */
  held_by: Schema.optionalKey(Schema.Union([Schema.Struct({ check: Text }), Schema.Literal("review")]))
})
export type ProjectRule = typeof ProjectRule.Type

export const RuleException = Schema.Struct({ rule: Slug, path: Text, until: Day, approved_by: Text, reason: Text })
export type RuleException = typeof RuleException.Type

export const Rules = Schema.Struct({ ...base, rules: Schema.Array(ProjectRule), exceptions: Schema.Array(RuleException) })
export type Rules = typeof Rules.Type

/** `record check` also looks for each `check` in the base, which this file cannot say. */
const rulesOfRules: ReadonlyArray<Rule<RecordOf<Rules>>> = [
  {
    id: "rule-once",
    satisfy: "Give each rule its own id",
    broken: ({ header }) => header.rules.flatMap(({ id }, at) => when(header.rules.findIndex((one) => one.id === id) !== at, `${id} is there twice`))
  },
  {
    id: "rule-holder",
    satisfy: "Name in `held_by` the check that fails, or `review`",
    broken: ({ header }) => header.rules.flatMap(({ id, held_by }) => when(held_by === undefined, `${id} is held by nothing`))
  },
  {
    id: "rule-exception-past",
    satisfy: "Correct the place, or give the exception another date and its reason",
    broken: ({ header }, today) => header.exceptions.flatMap(({ rule, path, until }) => when(until < today, `the exception of ${rule} for ${path} ended on ${until}`))
  },
  {
    id: "rule-exception-unknown",
    satisfy: "Name a rule of this file",
    broken: ({ header }) => header.exceptions.flatMap(({ rule }) => when(!header.rules.some(({ id }) => id === rule), `an exception names ${rule}, that does not exist`))
  }
]

export const rulesRecord = recordKind({ kind: "rules", path: only("rules.yaml"), form: "yaml", header: Rules, headings: [], rules: rulesOfRules })

/**
 * The day after which a check result with these rules no longer says anything. It is part of the tree key. An exception that is
 * past says no day: with it, no other one would change the key again.
 */
export const nextExpiry = (rules: Rules, today: string): Day | undefined =>
  rules.exceptions.map(({ until }) => until).filter((until) => until >= today).sort()[0]
