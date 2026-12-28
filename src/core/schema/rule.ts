import { Refused } from "./errors.ts"
import type { Day } from "./ids.ts"

/** Something that the content of one record has to meet. `broken` gives one sentence for each fault, and none when it holds. */
export interface Rule<in A> {
  readonly id: string
  readonly satisfy: string
  readonly broken: (value: A, today: Day) => ReadonlyArray<string>
}

export const refusals = <A>(rules: ReadonlyArray<Rule<A>>, value: A, today: Day): ReadonlyArray<Refused> =>
  rules.flatMap((rule) => rule.broken(value, today).map((says) => new Refused({ rule: rule.id, says, satisfy: rule.satisfy })))

export const when = (fault: boolean, says: string): ReadonlyArray<string> => (fault ? [says] : [])
