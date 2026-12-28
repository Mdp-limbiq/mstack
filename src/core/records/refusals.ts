import { Refused } from "../schema/errors.ts"

/** Several faults of one text are one refusal that says all of them, so that whoever wrote it corrects it in one go. */
export const together = ([first, ...rest]: readonly [Refused, ...Array<Refused>]): Refused => {
  if (rest.length === 0) return first
  const all = [first, ...rest]
  return new Refused({
    rule: first.rule,
    says: all.map(({ rule, says }) => (rule === first.rule ? says : `${rule}: ${says}`)).join("; "),
    satisfy: [...new Set(all.map(({ satisfy }) => satisfy))].join(". ")
  })
}

export const isFaulty = (all: ReadonlyArray<Refused>): all is readonly [Refused, ...Array<Refused>] => all.length > 0
