import type { ChangeFacts } from "../../services/stages.ts"
import type { Time } from "../../schema/ids.ts"
import type { DirectionRow } from "../../schema/tables/index.ts"
import { verdictOf } from "./last.ts"
import { failedReviews } from "./round.ts"

// A change that comes and goes: how many times its CTO directed it, and what else is known of its rounds.

/** In all its life, whichever submission each one was of. */
export const directionsTo = ({ directions }: ChangeFacts, to: DirectionRow["to"]): ReadonlyArray<DirectionRow> => directions.filter((one) => one.to === to)

/** The rounds that it had with that role, and when the last one of them was. A review that failed and the direction that came after it are one. */
export const roundsWith = (facts: ChangeFacts, to: DirectionRow["to"]) => {
  const [failed, directed] = [to === "writer" ? failedReviews(facts) : [], directionsTo(facts, to)]
  const most: ReadonlyArray<{ readonly at: Time }> = failed.length >= directed.length ? failed : directed
  return { rounds: most.length, since: most.at(-1)?.at }
}

export const passedReview = (facts: ChangeFacts): boolean => verdictOf(facts)?.state === "passed"

export const times = (count: number): string => (count === 1 ? "once" : `${count} times`)

/** What whoever has the next step has to know of it, or undefined when nobody directed it. */
export const roundsSaid = (facts: ChangeFacts, to: DirectionRow["to"]): string | undefined => {
  const count = directionsTo(facts, to).length
  if (count === 0) return undefined
  return `it was directed ${times(count)}${to === "writer" && passedReview(facts) ? ", and the review of its last commit had passed" : ""}`
}

export const emptyCommit = "a commit with no changes (`git commit --allow-empty`), that goes to review again"
export const endsIt = (change: string) => `\`abandon ${change}\`, or another approach with \`open <a new name> --replaces ${change}\``
