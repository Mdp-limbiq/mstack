import { Effect } from "effect"
import type { MethodRole } from "../schema/address.ts"
import { Refused, Unavailable } from "../schema/errors.ts"
import type { Slug } from "../schema/ids.ts"
import { readGuide, readGuides } from "./assets.ts"
import { inline } from "./words.ts"

export const guidesOf = Effect.fnUntraced(function*(role: MethodRole) {
  return yield* Effect.forEach(new Set((yield* readGuides())[role]), readGuide)
})

/** The chat asks by name and needs a refusal listing its choices. */
export const openGuide = Effect.fnUntraced(function*(id: Slug, role: MethodRole) {
  const its = (yield* readGuides())[role]
  if (!its.includes(id)) {
    if (role === "controller" || role === "portfolio-controller") {
      return yield* new Refused({
        rule: "not-for-controller",
        says: `the guide \`${id}\` is not one of the owner's chat`,
        satisfy: `Open one of these: ${inline(its)}`
      })
    }
    return yield* new Unavailable({ needs: `guidance/work/${id}.md`, says: `it is not a guide of ${role}` })
  }
  return (yield* readGuide(id)).text
})
