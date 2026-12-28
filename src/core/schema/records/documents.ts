import { Schema } from "effect"
import { Address } from "../address.ts"
import { Amount, Day, Slug, Text, TimeZone } from "../ids.ts"
import { base, oneOfMany, only, recordKind } from "./record.ts"

// The records that are mostly prose: runbooks, the page of the system, the costs, and notes.

/** Minute, hour, day of the month, month, day of the week. */
const cronFields = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]] as const
const partOfCron = /^(?:\*(?:\/(\d+))?|(\d+)(?:-(\d+)(?:\/(\d+))?)?)$/

/** What dsh reads, which has no names: a runbook with another thing would never run at its hour. */
const isCron = (text: string) => {
  const fields = text.split(" ")
  return fields.length === cronFields.length && cronFields.every(([least, most], at) =>
    fields[at]!.split(",").every((part) => {
      const [, everyOf, from, to = from, step] = partOfCron.exec(part) ?? []
      if (Number(everyOf ?? step ?? 1) < 1) return false
      return from === undefined ? part.startsWith("*") && partOfCron.test(part) : least <= Number(from) && Number(from) <= Number(to) && Number(to) <= most
    }))
}

export const Cron = Schema.String.pipe(
  Schema.check(Schema.makeFilter(isCron, { expected: "five fields of cron, in numbers, such as 0 9 * * 1" }))
)

export const Runbook = Schema.Struct({
  ...base,
  area: Slug,
  cto: Address,
  /** `null`: it runs only when a flag names it. */
  schedule: Schema.NullOr(Schema.Struct({ cron: Cron, time_zone: TimeZone })),
  /** Of the runbook of a restore: when a copy is restored the next time to see that it works, and what the last time showed. */
  drill: Schema.optionalKey(Schema.Struct({ due: Day, last: Schema.NullOr(Day), showed: Schema.NullOr(Text) }))
})
export type Runbook = typeof Runbook.Type

export const runbookRecord = recordKind({ kind: "runbook", path: oneOfMany("runbooks"), form: "markdown", header: Runbook, headings: [], rules: [] })

export const Plain = Schema.Struct(base)
export type Plain = typeof Plain.Type

export const systemRecord = recordKind({ kind: "system", path: only("system.md"), form: "markdown", header: Plain, headings: [], rules: [] })
export const infrastructureStateRecord = recordKind({ kind: "infrastructure-state", path: only("infrastructure/state.md"), form: "markdown", header: Plain, headings: [], rules: [] })
/** Read old rounds as text and let recovery finish a 2.0.3 intent that already contains one. */
export const productRoundRecord = recordKind({ kind: "product-round", path: oneOfMany("product/rounds"), form: "markdown", header: Plain, headings: [], rules: [] })
export const noteRecord = recordKind({ kind: "note", path: oneOfMany("notes"), form: "markdown", header: Plain, headings: [], rules: [] })

export const PaidService = Schema.Struct({
  name: Text,
  /** In USD. 0 when it costs nothing. */
  paid_by_month: Amount,
  /** Whose it is, by its name and never its password. */
  account: Text,
  /** `retire` refuses while a service that is paid has none. */
  how_to_close: Schema.NullOr(Text)
})
export type PaidService = typeof PaidService.Type

export const Costs = Schema.Struct({ ...base, services: Schema.Array(PaidService) })
export type Costs = typeof Costs.Type

export const costsRecord = recordKind({ kind: "costs", path: only("costs.md"), form: "markdown", header: Costs, headings: [], rules: [] })
