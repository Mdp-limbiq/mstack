import { Effect } from "effect"
import { figuresByDay } from "../figures/index.ts"
import type { Day } from "../schema/ids.ts"
import { dayAt, noVersion, sumOf, together } from "./lines.ts"
import type { Figures } from "./lines.ts"

/** The waits and the prompts, as `events --stats` counts them. */
export const figuresOfEachDay = Effect.fnUntraced(function*(since: Day) {
  const days = (yield* figuresByDay()).filter(({ day }) => day >= since)
  return days.flatMap(({ day, figures: { prompts, waits } }): Figures => {
    const its = { day: dayAt(day), ...noVersion }
    // `prompt_sha256` is `null` when nothing says which prompt a role had
    const reviewed = prompts.filter(({ first_reviews }) => first_reviews > 0)
    return [
      ...waits.map(({ count, minutes, role, waits_for }) => ({ kind: "waits", ...its, role, waits_for, count, minutes })),
      ...together(reviewed, ({ prompt_sha256, role }) => ({ role, prompt_sha256 })).map(([prompt, reviews]) => ({
        kind: "prompts",
        ...its,
        ...prompt,
        first_reviews: sumOf(reviews, ({ first_reviews }) => first_reviews),
        first_reviews_passed: sumOf(reviews, ({ first_reviews_passed }) => first_reviews_passed)
      }))
    ] as Figures
  })
})
